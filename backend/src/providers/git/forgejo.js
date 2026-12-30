const {
  ValidationError,
  ConflictError,
  MergeBlockedError,
  MergeHeadMovedError,
  MergeError,
} = require('../../errors/HttpError');
const {
  getCapabilities, webhookHeader, verifyHmacSha256,
} = require('./GitProvider');
const { isRetryableStatus } = require('../retryable');

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_PAGES = 50;
const REPO_SEGMENT = /^[A-Za-z0-9._-]+$/;
const PR_OPEN_ACTIONS = new Set([
  'opened', 'reopened', 'edited', 'synchronized', 'synchronize',
]);
const REVIEW_TYPE_DECISIONS = Object.freeze({
  pull_request_review_approved: 'approved',
  pull_request_review_rejected: 'changes_requested',
  pull_request_review_comment: 'commented',
});
// X-Forgejo-Event uses coarser names than X-Forgejo-Event-Type. A
// pull_request_comment event is a comment-only review, but the same value as
// an event type belongs to issue_comment (a PR conversation comment), which
// must not be recorded as a review.
const REVIEW_EVENT_DECISIONS = Object.freeze({
  ...REVIEW_TYPE_DECISIONS,
  pull_request_approved: 'approved',
  pull_request_rejected: 'changes_requested',
  pull_request_comment: 'commented',
});

/** Forgejo and Gitea use their own header prefix; accept the sibling too. */
function webhookHeaderNames(id, suffix) {
  const primary = id === 'gitea' ? 'x-gitea-' : 'x-forgejo-';
  const secondary = id === 'gitea' ? 'x-forgejo-' : 'x-gitea-';
  return [`${primary}${suffix}`, `${secondary}${suffix}`];
}

function repositoryName(repository) {
  if (!repository) return null;
  const owner = repository.owner && repository.owner.login;
  return repository.full_name || (owner && repository.name
    ? `${owner}/${repository.name}` : null);
}

function pullRequestFields(payload) {
  const pullRequest = payload.pull_request || {};
  const head = pullRequest.head || {};
  const base = pullRequest.base || {};
  const number = Number.isInteger(pullRequest.number)
    ? pullRequest.number : payload.number;
  return {
    eventAt: pullRequest.updated_at || null,
    repository: repositoryName(payload.repository),
    number: Number.isInteger(number) ? number : null,
    url: pullRequest.html_url || null,
    headBranch: head.ref || null,
    headSha: head.sha || null,
    baseBranch: base.ref || null,
  };
}

function isDraft(pullRequest) {
  return Boolean(pullRequest.draft || pullRequest.work_in_progress);
}

function pullRequestState(sync, action, pullRequest) {
  if (!pullRequest) return null;
  if (action === 'closed') return pullRequest.merged ? 'merged' : 'closed';
  // An edit after close/merge must not reopen the PR state.
  const state = String(pullRequest.state || '').toLowerCase();
  if (pullRequest.merged || state === 'closed') return null;
  if (sync || PR_OPEN_ACTIONS.has(action)) {
    return isDraft(pullRequest) ? 'draft' : 'open';
  }
  return null;
}

/** Event type first; fall back to review.type/state for older servers. */
function reviewDecision(eventType, review, eventHeader) {
  const direct = REVIEW_TYPE_DECISIONS[eventType]
    || REVIEW_TYPE_DECISIONS[review && review.type]
    || REVIEW_EVENT_DECISIONS[eventHeader];
  if (direct) return direct;
  const type = String((review && review.type) || '').toLowerCase();
  if (type.includes('approved')) return 'approved';
  if (type.includes('rejected') || type.includes('request')) return 'changes_requested';
  if (type.includes('comment')) return 'commented';
  const state = String((review && review.state) || '').toUpperCase();
  if (state === 'APPROVED') return 'approved';
  if (state === 'REQUEST_CHANGES' || state === 'CHANGES_REQUESTED') return 'changes_requested';
  if (state === 'COMMENT' || state === 'COMMENTED') return 'commented';
  return null;
}

function lowerHost(value) {
  return String(value || '').toLowerCase().replace(/\.+$/, '');
}

function stripGitSuffix(value) {
  return value.replace(/\.git$/i, '');
}

function repoName(value) {
  if (!REPO_SEGMENT.test(value) || value === '.' || value === '..') {
    throw new ValidationError('Forgejo/Gitea owner and repository must be plain path segments');
  }
  return value;
}

function splitRepoPath(pathname) {
  const path = stripGitSuffix(String(pathname || '').replace(/^\/+|\/+$/g, ''));
  const parts = path.split('/').filter(Boolean);
  if (parts.length !== 2) {
    throw new ValidationError('Forgejo/Gitea repository must be owner/repo');
  }
  return { owner: repoName(parts[0]), repo: repoName(parts[1]) };
}

function repoPath(owner, repo) {
  return `${encodeURIComponent(repoName(owner))}/${encodeURIComponent(repoName(repo))}`;
}

function contentsPath(path) {
  const raw = String(path || '');
  if (!raw || raw.startsWith('/') || raw.startsWith('\\')
      || /^[A-Za-z]:/.test(raw) || raw.includes('\\')) {
    throw new ValidationError(
      'Repository file path must be relative and use forward slashes');
  }
  const segments = raw.replace(/\/+$/, '').split('/');
  if (!segments.length || segments.some(segment => !segment || segment === '.' || segment === '..')) {
    throw new ValidationError('Repository file path is invalid');
  }
  return segments.map(encodeURIComponent).join('/');
}

function redactMergeMessage(value, secret = '') {
  let out = String(value || '');
  if (secret) out = out.split(String(secret)).join('[redacted]');
  out = out.replace(
    /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+)(?::[^/\s@]*)?@/gi,
    '$1[redacted]@'
  );
  return out.slice(0, 500);
}

function mergeErrorText(status, text, id = 'gitea', secret = '') {
  let message = String(text || '').trim();
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.message === 'string') message = parsed.message;
    else if (parsed && parsed.error) message = String(parsed.error);
  } catch {
    // The raw body is the best available message.
  }
  const label = id === 'forgejo' ? 'Forgejo' : 'Gitea';
  const safeMessage = redactMergeMessage(message, secret).trim() || 'not mergeable';
  return `${label} refused the merge${status ? ` (HTTP ${status})` : ''}: ${safeMessage}`;
}

function baseOrigin(baseUrl, id) {
  if (!baseUrl) throw new ValidationError(`${id} base URL is required`);
  try {
    return new URL(baseUrl);
  } catch {
    throw new ValidationError(`${id} base URL must be an absolute URL`);
  }
}

function assertBaseHost(hostname, base) {
  if (lowerHost(hostname) !== lowerHost(base.hostname)) {
    throw new ValidationError('Repository URL host must match the provider base URL');
  }
}

function assertHttpOrigin(url, base) {
  const defaultPort = protocol => (protocol === 'https:' ? '443' : '80');
  const samePort = (url.port || defaultPort(url.protocol))
    === (base.port || defaultPort(base.protocol));
  if (url.protocol !== base.protocol || !samePort) {
    throw new ValidationError('Repository URL scheme and port must match the provider base URL');
  }
  assertBaseHost(url.hostname, base);
}

function parseFullUrl(raw, base) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError('Repository URL must be an absolute URL');
  }
  const ssh = url.protocol === 'ssh:';
  const basePath = String(base.pathname || '').replace(/\/+$/, '');
  if (!ssh && url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ValidationError('Repository URL must use http, https or ssh');
  }
  if (url.search || url.hash) {
    throw new ValidationError('Repository URL must not contain a query or fragment');
  }
  if (ssh) {
    const user = (url.username || '').toLowerCase();
    if (url.password || (user && user !== 'git')) {
      throw new ValidationError('SSH repository URL must use the git user without a password');
    }
    assertBaseHost(url.hostname, base);
  } else {
    // HTTP(S) credentials never belong in a stored URL; the token is separate.
    if (url.username || url.password) {
      throw new ValidationError('Repository URLs must not contain credentials');
    }
    assertHttpOrigin(url, base);
    if (basePath && url.pathname !== basePath
        && !url.pathname.startsWith(`${basePath}/`)) {
      throw new ValidationError('Repository URL must be under the provider base URL path');
    }
  }
  // A sub-path installation puts the repository under the base path; strip it
  // so a shorthand-expanded clone URL round-trips through this parser.
  const pathname = !ssh && basePath && url.pathname.startsWith(`${basePath}/`)
    ? url.pathname.slice(basePath.length)
    : url.pathname;
  const { owner, repo } = splitRepoPath(pathname);
  return {
    host: lowerHost(url.hostname),
    protocol: ssh ? 'ssh' : url.protocol.replace(':', ''),
    owner,
    repo,
    cloneUrl: url.toString(),
  };
}

function parseScp(raw, base) {
  const match = /^(?:([^@/\s]+)@)?([^:/\s]+):(.+)$/.exec(raw);
  if (!match) return null;
  const user = (match[1] || '').toLowerCase();
  if (user && user !== 'git') {
    throw new ValidationError('SSH repository URL must use the git user');
  }
  assertBaseHost(match[2], base);
  const { owner, repo } = splitRepoPath(match[3]);
  return {
    host: lowerHost(match[2]),
    protocol: 'ssh',
    owner,
    repo,
    cloneUrl: raw,
  };
}

/**
 * Decode the escapes Git puts in quoted paths. Octal sequences are treated as
 * UTF-8 bytes; non-UTF-8 repository paths are decoded best-effort.
 */
function unescapeGitPath(value) {
  const input = String(value);
  const map = {
    '"': '"', '\\': '\\', a: '\x07', t: '\t', n: '\n', r: '\r', b: '\b', f: '\f', v: '\v',
  };
  let out = '';
  let bytes = [];
  const flush = () => {
    if (bytes.length) {
      out += Buffer.from(bytes).toString('utf8');
      bytes = [];
    }
  };
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] !== '\\' || i + 1 >= input.length) {
      flush();
      out += input[i];
      continue;
    }
    const octal = /^[0-7]{3}$/.exec(input.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
      continue;
    }
    const next = input[i + 1];
    if (map[next] !== undefined) {
      flush();
      out += map[next];
      i += 1;
      continue;
    }
    flush();
    out += input[i];
  }
  flush();
  return out;
}

/**
 * Extract the two paths from a `diff --git a/x b/x` header. Git quotes paths
 * that contain spaces or special characters.
 */
function headerPaths(line) {
  const match = /^(?:"a\/(.+)"|a\/(.+)) (?:"b\/(.+)"|b\/(.+))$/.exec(line || '');
  if (!match) return null;
  return {
    from: match[1] !== undefined ? unescapeGitPath(match[1]) : match[2],
    to: match[3] !== undefined ? unescapeGitPath(match[3]) : match[4],
  };
}

/**
 * Normalise a path from a `+++`/`---` line: strip a trailing tab/timestamp,
 * unquote, unescape and drop the single `a/`/`b/` prefix.
 */
function indexPath(value) {
  const path = String(value || '').trimEnd().replace(/\t.*$/, '');
  if (path.length > 1 && path.startsWith('"') && path.endsWith('"')) {
    return unescapeGitPath(path.slice(1, -1)).replace(/^[ab]\//, '');
  }
  return path.replace(/^[ab]\//, '');
}

/**
 * Normalise a path from a `rename` line. These carry no `a/`/`b/` prefix.
 */
function diffPath(value) {
  let path = String(value || '').trimEnd().replace(/\t.*$/, '');
  if (path.length > 1 && path.startsWith('"') && path.endsWith('"')) {
    path = unescapeGitPath(path.slice(1, -1));
  }
  return path;
}

/**
 * Parse a unified diff (Forgejo/Gitea `.diff` endpoint) into the same file
 * shape the GitHub provider returns, so review tooling reads both alike.
 */
function parseDiff(text) {
  const files = [];
  for (const block of String(text || '').split(/^diff --git /m).slice(1)) {
    const lines = block.split('\n');
    const header = headerPaths(lines[0]);
    const renamed = /^rename to (.+)$/m.exec(block);
    const added = /^\+\+\+ (.*)$/m.exec(block);
    const removed = /^--- (.*)$/m.exec(block);
    const addedPath = added && added[1] !== '/dev/null' ? indexPath(added[1]) : null;
    const removedPath = removed && removed[1] !== '/dev/null' ? indexPath(removed[1]) : null;
    // `+++`/`---` name one path each, so prefer them over the `diff --git`
    // header, which is ambiguous for a path containing a literal ` b/`.
    // Binary blocks have neither line and fall back to the header.
    const filename = diffPath(renamed && renamed[1])
      || addedPath
      || removedPath
      || (header && header.to);
    if (!filename) continue;
    const binary = /^Binary files .* differ$/m.test(block);
    let additions = 0;
    let deletions = 0;
    for (const line of lines.slice(1)) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) additions += 1;
      else if (line.startsWith('-')) deletions += 1;
    }
    files.push({
      filename,
      status: /^new file mode/m.test(block) ? 'added'
        : /^deleted file mode/m.test(block) ? 'removed'
          : renamed ? 'renamed' : 'modified',
      additions,
      deletions,
      changes: additions + deletions,
      patch: binary ? '' : `diff --git ${block}`.trimEnd(),
    });
  }
  return files;
}

/** Forgejo/Gitea share the same `/api/v1` surface; the id selects the capability. */
class ForgejoGitProvider {
  constructor(config = {}, id = 'forgejo') {
    this.id = id;
    this.capabilities = getCapabilities(id);
    this.config = config;
    this.baseUrl = String(config.baseUrl || '').replace(/\/+$/, '');
    this.token = config.credential || config.token || '';
    this.authMode = config.authMode || 'pat';
  }

  get apiBase() {
    if (!this.baseUrl) throw new ValidationError(`${this.id} base URL is required`);
    return `${this.baseUrl}/api/v1`;
  }

  parseRepoUrl(repoUrl) {
    const raw = String(repoUrl || '').trim();
    if (!raw) throw new ValidationError('Repository URL is required');
    const base = baseOrigin(this.baseUrl, this.id);
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return parseFullUrl(raw, base);
    const scp = parseScp(raw, base);
    if (scp) return scp;
    if (/[\s@:?\\]/.test(raw) || !/^[^/]+\/[^/]+$/.test(raw)) {
      throw new ValidationError('Forgejo/Gitea repository must be owner/repo');
    }
    const { owner, repo } = splitRepoPath(raw);
    return {
      host: lowerHost(base.hostname),
      protocol: base.protocol.replace(':', ''),
      owner,
      repo,
      cloneUrl: `${this.baseUrl}/${owner}/${repo}.git`,
    };
  }

  async request(method, path, { body = null, accept = 'application/json' } = {}) {
    if (!this.token) throw new ValidationError(`${this.id} token is required`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(this.apiBase + path, {
        method,
        headers: {
          Authorization: `token ${this.token}`,
          Accept: accept,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: controller.signal,
      });
      const text = await response.text();
      return { response, text };
    } finally {
      clearTimeout(timer);
    }
  }

  async validateRepoAccess(repoUrl, credential = this.token) {
    if (!credential) {
      return { accessible: false, defaultBranch: null, error: 'A token is required' };
    }
    this.token = credential;
    try {
      const parsed = this.parseRepoUrl(repoUrl);
      const { response, text } = await this.request(
        'GET', `/repos/${repoPath(parsed.owner, parsed.repo)}`);
      if (!response.ok) {
        return { accessible: false, defaultBranch: null, error: `HTTP ${response.status}` };
      }
      const data = JSON.parse(text);
      return {
        accessible: true,
        defaultBranch: data.default_branch || null,
        private: data.private,
        error: null,
      };
    } catch (error) {
      return { accessible: false, defaultBranch: null, error: error.message };
    }
  }

  async validateCredential(credential = this.token) {
    return { valid: Boolean(credential && String(credential).trim()) };
  }

  async getDefaultBranch(repoUrl) {
    const validation = await this.validateRepoAccess(repoUrl);
    if (!validation.accessible) throw new ValidationError(validation.error);
    return validation.defaultBranch;
  }

  getCloneUrl(repoUrl) {
    return this.parseRepoUrl(repoUrl).cloneUrl;
  }

  async getFileContent(projectRepo, path, ref = null) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const effectiveRef = ref || projectRepo.defaultBranch || projectRepo.default_branch || 'main';
    const { response, text } = await this.request(
      'GET',
      `/repos/${repoPath(parsed.owner, parsed.repo)}/contents/${contentsPath(path)}`
        + `?ref=${encodeURIComponent(effectiveRef)}`
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new ValidationError(`Failed to read file: HTTP ${response.status}`);
    }
    const data = JSON.parse(text);
    if (Array.isArray(data)) return null;
    if (data && data.encoding === 'base64' && typeof data.content === 'string') {
      return Buffer.from(data.content, 'base64').toString('utf8');
    }
    return data && typeof data.content === 'string' ? data.content : null;
  }

  async createBranch(projectRepo, ticketId, ticketTitle) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const branchName = `vibecode/ticket-${ticketId}-${String(ticketTitle)
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50)}`;
    const base = projectRepo.defaultBranch || projectRepo.default_branch || 'main';
    const { response, text } = await this.request(
      'POST',
      `/repos/${repoPath(parsed.owner, parsed.repo)}/branches`,
      { body: { new_branch_name: branchName, old_branch_name: base } }
    );
    if (response.ok) return branchName;
    if (response.status === 409 || (response.status === 422 && /already exists/i.test(text))) {
      return branchName;
    }
    throw new ValidationError(`Failed to create branch ${branchName}: HTTP ${response.status}`);
  }

  async deleteBranch(projectRepo, branchName) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const { response } = await this.request(
      'DELETE',
      `/repos/${repoPath(parsed.owner, parsed.repo)}/branches/${encodeURIComponent(branchName)}`
    );
    if (!response.ok && response.status !== 404) {
      throw new ValidationError(`Failed to delete branch ${branchName}: HTTP ${response.status}`);
    }
  }

  async listBranches(projectRepo) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const base = `/repos/${repoPath(parsed.owner, parsed.repo)}/branches`;
    const branches = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { response, text } = await this.request(
        'GET', `${base}?limit=50&page=${page}`);
      if (!response.ok) {
        throw new ValidationError(`Failed to list branches: HTTP ${response.status}`);
      }
      const batch = JSON.parse(text);
      branches.push(...batch);
      if (batch.length < 50) break;
    }
    return branches
      .map(branch => branch.name)
      .filter(name => name?.startsWith('vibecode/ticket-'));
  }

  _formatReview(data) {
    return {
      id: data.id,
      number: data.number,
      url: data.html_url || data.url,
      state: data.state,
    };
  }

  async _findReview(parsed, branchName) {
    const base = `/repos/${repoPath(parsed.owner, parsed.repo)}/pulls`
      + '?state=open&limit=50';
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { response, text } = await this.request('GET', `${base}&page=${page}`);
      if (!response.ok) return null;
      const batch = JSON.parse(text);
      const existing = batch.find(
        pull => pull && pull.head && pull.head.ref === branchName);
      if (existing) return this._formatReview(existing);
      if (batch.length < 50) break;
    }
    return null;
  }

  async createReviewRequest(projectRepo, ticketId, ticketTitle, branchName, description) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const base = projectRepo.defaultBranch || projectRepo.default_branch || 'main';
    const body = description || '';
    const { response, text } = await this.request(
      'POST',
      `/repos/${repoPath(parsed.owner, parsed.repo)}/pulls`,
      {
        body: {
          title: `[Ticket #${ticketId}] ${ticketTitle}`,
          body,
          head: branchName,
          base,
        },
      }
    );
    if (response.ok) return this._formatReview(JSON.parse(text));
    if (response.status === 409 || (response.status === 422 && /already exists/i.test(text))) {
      const existing = await this._findReview(parsed, branchName);
      if (existing) return existing;
    }
    throw new ValidationError(`Failed to create review request: HTTP ${response.status}`);
  }

  async listReviewRequests(projectRepo) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const base = `/repos/${repoPath(parsed.owner, parsed.repo)}/pulls`
      + '?state=open&limit=50';
    const pulls = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { response, text } = await this.request('GET', `${base}&page=${page}`);
      if (!response.ok) {
        throw new ValidationError(
          `Failed to list review requests: HTTP ${response.status}`);
      }
      const batch = JSON.parse(text);
      pulls.push(...batch);
      if (batch.length < 50) break;
    }
    return pulls
      .filter(pull => pull && pull.head && String(pull.head.ref || '')
        .startsWith('vibecode/ticket-'))
      .map(pull => this._formatReview(pull));
  }

  async getReviewDiff(projectRepo, reviewNumber) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const number = encodeURIComponent(reviewNumber);
    const { response, text } = await this.request(
      'GET',
      `/repos/${repoPath(parsed.owner, parsed.repo)}/pulls/${number}.diff`,
      { accept: 'text/plain' }
    );
    if (!response.ok) {
      throw new ValidationError(`Failed to read review diff: HTTP ${response.status}`);
    }
    return { files: parseDiff(text), prNumber: Number(reviewNumber) };
  }

  /**
   * fg-159: publish or update one marker-keyed QA report issue comment on a
   * pull request. Forgejo/Gitea expose PR conversation comments through the
   * issue comments API, which supports in-place updates for reruns.
   */
  async publishReviewReport(projectRepo, reviewNumber, { marker, headSha, body }) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const repoBase = `/repos/${repoPath(parsed.owner, parsed.repo)}`;
    const number = encodeURIComponent(reviewNumber);
    const expected = String(headSha || '').trim().toLowerCase();
    if (!marker || !body || !expected) {
      throw new ValidationError('marker, body and headSha are required');
    }
    for (let page = 1; page <= 10; page += 1) {
      const { response, text } = await this.request(
        'GET',
        `${repoBase}/issues/${number}/comments?limit=50&page=${page}`
      );
      if (!response.ok) {
        throw new ValidationError(
          `Failed to list review comments: HTTP ${response.status}`);
      }
      const comments = JSON.parse(text);
      if (!Array.isArray(comments) || comments.length === 0) break;
      const existing = comments.find((comment) => (
        comment && typeof comment.body === 'string'
          && comment.body.startsWith(marker)
      ));
      if (existing) {
        const updated = await this.request(
          'PATCH',
          `${repoBase}/issues/comments/${encodeURIComponent(existing.id)}`,
          { body: { body } }
        );
        if (!updated.response.ok) {
          throw new ValidationError(
            `Failed to update review report: HTTP ${updated.response.status}`);
        }
        const comment = JSON.parse(updated.text);
        return { reviewId: comment.id || existing.id, updated: true };
      }
      if (comments.length < 50) break;
    }
    const { response: pullResponse, text: pullText } = await this.request(
      'GET',
      `${repoBase}/pulls/${number}`
    );
    if (!pullResponse.ok) {
      throw new ValidationError(
        `Failed to read review request: HTTP ${pullResponse.status}`);
    }
    const pull = JSON.parse(pullText);
    const head = pull && pull.head && pull.head.sha;
    if (!head || String(head).trim().toLowerCase() !== expected) {
      throw new ConflictError(
        `Review head moved from ${expected} to ${head || 'unknown'}`);
    }
    const { response: createdResponse, text: createdText } = await this.request(
      'POST',
      `${repoBase}/issues/${number}/comments`,
      { body: { body } }
    );
    if (!createdResponse.ok) {
      throw new ValidationError(
        `Failed to publish review report: HTTP ${createdResponse.status}`);
    }
    const comment = JSON.parse(createdText);
    return { reviewId: comment.id, updated: false };
  }

  /**
   * Read one review request so mergeability and review checks work for
   * Forgejo/Gitea just like GitHub/GitLab. Gitea exposes `mergeable` as a
   * boolean and `merged` beside the open/closed state.
   */
  async mergeReview(projectRepo, reviewNumber, {
    method = 'squash',
    expectedHeadSha = null,
    commitTitle = null,
    commitMessage = null,
  } = {}) {
    const mergeMethod = String(method || '').trim().toLowerCase();
    if (!this.capabilities.mergeMethods.includes(mergeMethod)) {
      throw new MergeBlockedError(
        `The ${this.capabilities.label} provider does not support the `
          + `${mergeMethod} merge method`,
        { state: 'unsupported', mergeMethod }
      );
    }
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const number = encodeURIComponent(reviewNumber);
    const body = { Do: mergeMethod };
    if (expectedHeadSha) body.head_commit_id = String(expectedHeadSha);
    if (commitTitle) body.MergeTitleField = String(commitTitle);
    if (commitMessage) body.MergeMessageField = String(commitMessage);
    let response;
    let text;
    try {
      ({ response, text } = await this.request(
        'POST',
        `/repos/${repoPath(parsed.owner, parsed.repo)}/pulls/${number}/merge`,
        { body }
      ));
    } catch (error) {
      throw new MergeError(
        `${this.capabilities.label} could not merge the review: `
          + `${redactMergeMessage(error.message || 'network error', this.token)}`,
        { retryable: true }
      );
    }
    if (!response.ok) {
      if (response.status === 404) {
        throw new MergeBlockedError(mergeErrorText(response.status, text, this.id, this.token), {
          providerStatus: response.status,
          state: 'blocked',
        });
      }
      if ([400, 405, 406, 409, 422, 423].includes(response.status)) {
        if (/(head|sha|commit)/i.test(text)
            && /(mismatch|not match|match|modified|changed)/i.test(text)) {
          throw new MergeHeadMovedError(
            `${this.capabilities.label} rejected the merge because the head moved`,
            { providerStatus: response.status }
          );
        }
        throw new MergeBlockedError(mergeErrorText(response.status, text, this.id, this.token), {
          providerStatus: response.status,
          state: 'blocked',
        });
      }
      throw new MergeError(
        `${this.capabilities.label} could not merge the review (HTTP ${response.status})`,
        {
          retryable: isRetryableStatus(response.status, text),
          providerStatus: response.status,
        }
      );
    }
    let mergedReview = null;
    try {
      mergedReview = await this.getReviewRequest(projectRepo, reviewNumber);
    } catch (error) {
      // A transient read failure after the POST must fail closed and stay
      // retryable: MergeService reconciles an already-merged review before
      // calling the provider again.
      throw new MergeError(
        `${this.capabilities.label} merged the review but could not verify it: `
          + `${redactMergeMessage(error.message || 'read failed', this.token)}`,
        { retryable: true, providerStatus: response.status }
      );
    }
    if (!mergedReview || mergedReview.merged !== true) {
      throw new MergeBlockedError(
        `${this.capabilities.label} did not confirm the merge`,
        { state: 'blocked', providerStatus: response.status }
      );
    }
    return {
      merged: true,
      sha: mergedReview?.mergeCommitSha || null,
      message: null,
      method: mergeMethod,
    };
  }

  async getReviewRequest(projectRepo, reviewNumber) {
    const parsed = this.parseRepoUrl(projectRepo.repoUrl);
    const number = encodeURIComponent(reviewNumber);
    const { response, text } = await this.request(
      'GET',
      `/repos/${repoPath(parsed.owner, parsed.repo)}/pulls/${number}`
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new ValidationError(`Failed to read review request: HTTP ${response.status}`);
    }
    const data = JSON.parse(text);
    if (!data || !data.head || !data.head.ref || !data.head.sha) return null;
    return {
      number: data.number,
      branch: data.head.ref,
      headSha: data.head.sha,
      url: data.html_url || data.url || null,
      state: data.state || null,
      merged: data.merged === true,
      mergeCommitSha: data.merge_commit_sha || null,
      baseBranch: data.base?.ref || null,
      baseSha: data.base?.sha || null,
      mergeable: typeof data.mergeable === 'boolean' ? data.mergeable : null,
      mergeableState: data.mergeable_state || null,
    };
  }

  _webhookHeader(headers, suffix) {
    for (const name of webhookHeaderNames(this.id, suffix)) {
      const value = webhookHeader(headers, name);
      if (value != null) return value;
    }
    return null;
  }

  verifyWebhook(headers, rawBody, secret) {
    return verifyHmacSha256(
      rawBody,
      secret,
      this._webhookHeader(headers, 'signature'),
      { prefix: '' }
    );
  }

  normalizeWebhookEvent(headers, payload) {
    if (!payload || typeof payload !== 'object') return null;
    const event = String(this._webhookHeader(headers, 'event') || '').toLowerCase();
    const eventType = String(this._webhookHeader(headers, 'event-type') || '').toLowerCase();
    const deliveryId = this._webhookHeader(headers, 'delivery');

    // PR conversation comments arrive as issue_comment with the
    // pull_request_comment event type; they are not reviews.
    if (event === 'issue_comment') return null;

    if (event === 'pull_request' || event === 'pull_request_sync') {
      const sync = event === 'pull_request_sync' || eventType === 'pull_request_sync';
      const state = pullRequestState(sync, payload.action, payload.pull_request);
      if (!state) return null;
      const fields = pullRequestFields(payload);
      return {
        deliveryId,
        event: 'pull_request',
        action: payload.action || null,
        ...fields,
        reviewedSha: fields.headSha,
        state,
        reviewDecision: null,
      };
    }

    const isReview = event.includes('review') || Boolean(REVIEW_TYPE_DECISIONS[eventType])
      || Boolean(REVIEW_EVENT_DECISIONS[event]);
    if (!isReview) return null;
    const review = payload.review || {};
    const decision = reviewDecision(eventType, review, event);
    if (!decision) return null;
    const fields = pullRequestFields(payload);
    return {
      deliveryId,
      event: 'pull_request_review',
      action: payload.action || eventType || event,
      ...fields,
      // Forgejo/Gitea expose the reviewed commit at the top level; review.commit_id
      // is a different field and must never be used here.
      reviewedSha: payload.commit_id || null,
      reviewBody: typeof review.content === 'string' && review.content.trim() !== ''
        ? review.content
        : (typeof review.body === 'string' && review.body.trim() !== ''
          ? review.body : null),
      state: 'review',
      reviewDecision: decision,
    };
  }
}

function createProvider(config, id = 'forgejo') {
  return new ForgejoGitProvider(config, id);
}

module.exports = { ForgejoGitProvider, createProvider };
