const {
  ValidationError,
  ConflictError,
  MergeBlockedError,
  MergeHeadMovedError,
  MergeError,
  ReviewUpdateError,
} = require('../../errors/HttpError');
const {
  getCapabilities, webhookHeader, verifySharedSecret, safeReviewUrl,
} = require('./GitProvider');
const { isRetryableStatus } = require('../retryable');

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_PAGES = 50;
const REPO_SEGMENT = /^[A-Za-z0-9._-]+$/;
const HTTPS_ONLY = 'GitLab connections require an HTTPS clone URL; SSH push is not supported';
const MERGE_REQUEST_EVENT = 'merge request hook';
const OPEN_ACTIONS = new Set(['open', 'update', 'reopen']);
const TERMINAL_STATES = new Set(['closed', 'merged']);

function webhookRepositoryName(payload) {
  const project = payload && payload.project;
  return project && typeof project.path_with_namespace === 'string'
    ? project.path_with_namespace : null;
}

/**
 * GitLab signals drafts with either `draft` or the legacy `work_in_progress`.
 * `update` covers a draft toggle, so it maps to draft only when that flag is
 * set; otherwise it keeps the review open. A title/label edit delivered after
 * close or merge reports `state='closed'`/`'merged'` and must not reopen it.
 */
function mergeRequestState(action, attributes) {
  if (!attributes) return null;
  if (action === 'merge') return 'merged';
  if (action === 'close') return 'closed';
  if (OPEN_ACTIONS.has(action)) {
    const state = String(attributes.state || '').toLowerCase();
    if (TERMINAL_STATES.has(state)) return null;
    return attributes.draft || attributes.work_in_progress ? 'draft' : 'open';
  }
  if (action === 'approved' || action === 'unapproved') return 'review';
  return null;
}

function mergeRequestFields(payload) {
  const attributes = payload.object_attributes || {};
  return {
    eventAt: attributes.updated_at || null,
    repository: webhookRepositoryName(payload),
    number: Number.isInteger(attributes.iid) ? attributes.iid : null,
    url: attributes.url || null,
    headBranch: attributes.source_branch || null,
    headSha: attributes.last_commit?.id
      || payload.merge_request?.last_commit?.id
      || null,
    baseBranch: attributes.target_branch || null,
  };
}

function reviewDecisionFor(action) {
  if (action === 'approved') return 'approved';
  if (action === 'unapproved') return 'commented';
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
    throw new ValidationError('GitLab group and project must be plain path segments');
  }
  return value;
}

/** GitLab projects may live under subgroups, so keep every owner segment. */
function splitRepoPath(pathname) {
  const path = stripGitSuffix(String(pathname || '').replace(/^\/+|\/+$/g, ''));
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new ValidationError('GitLab repository must be group/project');
  }
  const repo = repoName(parts.pop());
  const owner = parts.map(part => repoName(part)).join('/');
  return { owner, repo };
}

function baseOrigin(baseUrl, id) {
  if (!baseUrl) throw new ValidationError(`${id} base URL is required`);
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ValidationError(`${id} base URL must be an absolute URL`);
  }
  if (url.protocol !== 'https:') {
    throw new ValidationError(`${id} base URL must use https`);
  }
  return url;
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
  // A relative URL root prefixes the clone path; strip it so a shorthand
  // expansion round-trips through this parser.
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

function projectKey(parsed) {
  return encodeURIComponent(`${parsed.owner}/${parsed.repo}`);
}

function branchNameFor(ticketId, ticketTitle) {
  return `vibecode/ticket-${ticketId}-${String(ticketTitle)
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50)}`;
}

/**
 * GitLab's merge-request URL ends in `/-/merge_requests/<iid>`; the API state
 * is `opened`, which we normalise to the `open` used by the other providers.
 */
function reviewState(value) {
  return value === 'opened' ? 'open' : value;
}

function quoteGitPath(path) {
  if (!/[\s"\\]/.test(path)) return path;
  return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\t/g, '\\t').replace(/\n/g, '\\n')}"`;
}

function parseChanges(data) {
  const changes = Array.isArray(data && data.changes) ? data.changes : [];
  return changes.map((change) => {
    const oldPath = String(change.old_path || '');
    const newPath = String(change.new_path || '');
    const filename = newPath || oldPath;
    const diff = String(change.diff || '');
    let additions = 0;
    let deletions = 0;
    // GitLab's per-file diff starts at the hunk and has no ---/+++ headers, so
    // a content line beginning with ++ or -- is a real addition/removal.
    for (const line of diff.split('\n')) {
      if (line.startsWith('+')) additions += 1;
      else if (line.startsWith('-')) deletions += 1;
    }
    return {
      filename,
      status: change.new_file ? 'added'
        : change.deleted_file ? 'removed'
          : change.renamed_file ? 'renamed' : 'modified',
      additions,
      deletions,
      changes: additions + deletions,
      patch: diff
        ? `diff --git ${quoteGitPath(`a/${oldPath}`)} ${quoteGitPath(`b/${newPath}`)}\n${diff}`
        : '',
    };
  });
}

function pipelineState(status) {
  switch (String(status || '').toLowerCase()) {
    case 'success': return 'success';
    // A skipped job is green for the gate; GitHub normalizes the same way.
    case 'skipped': return 'success';
    // A manual job is a human gate, not a green result.
    case 'manual': return 'pending';
    case 'failed':
    case 'canceled':
    case 'cancelled':
      return 'failure';
    case 'running':
    case 'pending':
    case 'created':
    case 'preparing':
    case 'waiting_for_resource':
    case 'waiting_for_callback':
    case 'scheduled':
    // Cancellation is in flight but the pipeline has not stopped yet.
    case 'canceling':
    case 'cancelling':
      return 'pending';
    default:
      // An unrecognized status is not evidence of a green pipeline: fail
      // closed rather than let the merge gate treat it as success.
      return 'failure';
  }
}

function statusTime(status) {
  const value = Date.parse(status.finished_at || status.created_at);
  return Number.isFinite(value) ? value : null;
}

/**
 * GitLab's commit statuses are the post-merge equivalent of GitHub's check
 * runs. Keep the newest entry per name (the API can return several attempts)
 * and normalize unknown states to failure so the verification gate fails
 * closed.
 */
function dedupeCommitStatuses(statuses) {
  const byName = new Map();
  for (const status of statuses) {
    const name = String(status.name || status.stage || 'status');
    const entry = {
      name,
      state: pipelineState(status.status),
      source: 'status',
      url: status.target_url || null,
    };
    const key = name.toLowerCase();
    const current = byName.get(key);
    if (!current) {
      byName.set(key, { entry, time: statusTime(status) });
      continue;
    }
    const time = statusTime(status);
    if (time != null && current.time != null && time > current.time) {
      byName.set(key, { entry, time });
    }
  }
  return [...byName.values()].map(value => value.entry);
}

function aggregateStates(checks) {
  if (!checks.length) return 'none';
  if (checks.some(check => check.state === 'failure')) return 'failure';
  if (checks.some(check => check.state === 'pending')) return 'pending';
  return 'success';
}

/**
 * fg-123 (fg-114 D1): GitLab deployment states map onto the verifier's
 * success/failure/pending vocabulary. A canceled deployment did not complete,
 * so it fails closed; running/blocked/created states stay pending.
 */
function normalizeDeploymentState(state) {
  const text = String(state || '').trim().toLowerCase();
  if (text === 'success') return 'success';
  if (['failed', 'failure', 'canceled', 'cancelled', 'error'].includes(text)) {
    return 'failure';
  }
  return text === '' ? 'missing' : 'pending';
}

function deploymentTime(deployment) {
  const raw = deployment && (deployment.updated_at || deployment.created_at);
  const time = Date.parse(raw || '');
  return Number.isFinite(time) ? time : 0;
}

function newestDeployment(deployments) {
  let newest = null;
  let newestTime = -Infinity;
  for (const deployment of deployments) {
    const time = deploymentTime(deployment);
    if (!newest || time > newestTime) {
      newest = deployment;
      newestTime = time;
    }
  }
  return newest;
}

function classifyGitlabRevert(status, text) {
  const message = String(text || '').trim() || 'not revertible';
  if (status == null) {
    return new ReviewUpdateError(
      `GitLab could not revert the merge: ${message}`,
      { retryable: true });
  }
  if (status === 400 || status === 409 || status === 422) {
    return new ConflictError(
      `GitLab could not revert the merge: ${message}`);
  }
  return new ReviewUpdateError(
    `GitLab could not revert the merge (HTTP ${status}): ${message}`,
    { retryable: isRetryableStatus(status, message), providerStatus: status });
}

function mergeErrorText(status, text) {
  let message = text;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.message === 'string') message = parsed.message;
    else if (parsed && parsed.error) message = String(parsed.error);
  } catch {
    // The raw body is the best available message.
  }
  return `GitLab refused the merge${status ? ` (HTTP ${status})` : ''}: `
    + `${String(message || '').trim() || 'not mergeable'}`;
}

class GitLabGitProvider {
  constructor(config = {}) {
    this.id = 'gitlab';
    this.capabilities = getCapabilities(this.id);
    this.config = config;
    this.baseUrl = String(config.baseUrl || '').replace(/\/+$/, '');
    this.token = config.credential || config.token || '';
    this.authMode = config.authMode || 'pat';
  }

  get apiBase() {
    if (!this.baseUrl) throw new ValidationError('gitlab base URL is required');
    return `${this.baseUrl}/api/v4`;
  }

  parseRepoUrl(repoUrl) {
    const raw = String(repoUrl || '').trim();
    if (!raw) throw new ValidationError('Repository URL is required');
    const base = baseOrigin(this.baseUrl, this.id);
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      const parsed = parseFullUrl(raw, base);
      if (parsed.protocol === 'ssh') throw new ValidationError(HTTPS_ONLY);
      return parsed;
    }
    const scp = parseScp(raw, base);
    if (scp) throw new ValidationError(HTTPS_ONLY);
    if (/[\s@:?\\]/.test(raw) || !/^[^/]+\/.+$/.test(raw)) {
      throw new ValidationError('GitLab repository must be group/project');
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
    if (!this.token) throw new ValidationError('gitlab token is required');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(this.apiBase + path, {
        method,
        headers: {
          'PRIVATE-TOKEN': this.token,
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

  _configuredProjectId() {
    const value = this.config && this.config.projectId;
    return value !== null && value !== undefined && String(value).trim()
      ? encodeURIComponent(String(value).trim())
      : null;
  }

  _projectId(projectRepo) {
    const explicit = projectRepo && projectRepo.providerProjectId;
    if (explicit !== null && explicit !== undefined && String(explicit).trim()) {
      return encodeURIComponent(String(explicit).trim());
    }
    return this._configuredProjectId() || projectKey(this.parseRepoUrl(projectRepo.repoUrl));
  }

  _baseBranch(projectRepo) {
    return projectRepo.defaultBranch || projectRepo.default_branch || 'main';
  }

  async validateRepoAccess(repoUrl, credential = this.token) {
    if (!credential) {
      return { accessible: false, defaultBranch: null, error: 'A token is required' };
    }
    this.token = credential;
    try {
      const parsed = this.parseRepoUrl(repoUrl);
      const projectId = this._configuredProjectId() || projectKey(parsed);
      const { response, text } = await this.request(
        'GET', `/projects/${projectId}`);
      if (!response.ok) {
        return { accessible: false, defaultBranch: null, error: `HTTP ${response.status}` };
      }
      const data = JSON.parse(text);
      return {
        accessible: true,
        defaultBranch: data.default_branch || null,
        private: data.visibility !== 'public',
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
    const encodedPath = encodeURIComponent(String(path || '').replace(/^\/+/, ''));
    const effectiveRef = ref || projectRepo.defaultBranch || projectRepo.default_branch || 'HEAD';
    const query = `?ref=${encodeURIComponent(effectiveRef)}`;
    const { response, text } = await this.request(
      'GET',
      `/projects/${this._projectId(projectRepo)}/repository/files/${encodedPath}/raw${query}`,
      { accept: 'text/plain' }
    );
    return response.ok ? text : null;
  }

  async createBranch(projectRepo, ticketId, ticketTitle) {
    const branchName = branchNameFor(ticketId, ticketTitle);
    const { response, text } = await this.request(
      'POST',
      `/projects/${this._projectId(projectRepo)}/repository/branches`,
      { body: { branch: branchName, ref: this._baseBranch(projectRepo) } }
    );
    if (response.ok) return branchName;
    if ((response.status === 400 || response.status === 409)
        && /already exists/i.test(text)) {
      return branchName;
    }
    throw new ValidationError(`Failed to create branch ${branchName}: HTTP ${response.status}`);
  }

  async deleteBranch(projectRepo, branchName) {
    const { response } = await this.request(
      'DELETE',
      `/projects/${this._projectId(projectRepo)}/repository/branches/`
        + encodeURIComponent(branchName)
    );
    if (!response.ok && response.status !== 404) {
      throw new ValidationError(`Failed to delete branch ${branchName}: HTTP ${response.status}`);
    }
  }

  async listBranches(projectRepo) {
    const base = `/projects/${this._projectId(projectRepo)}/repository/branches`;
    const branches = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { response, text } = await this.request(
        'GET', `${base}?per_page=100&page=${page}`);
      if (!response.ok) {
        throw new ValidationError(`Failed to list branches: HTTP ${response.status}`);
      }
      const batch = JSON.parse(text);
      branches.push(...batch);
      if (batch.length < 100) break;
    }
    return branches
      .map(branch => branch.name)
      .filter(name => name?.startsWith('vibecode/ticket-'));
  }

  _formatReview(data) {
    return {
      id: data.id,
      number: data.iid,
      url: data.web_url,
      state: reviewState(data.state),
    };
  }

  async _findReview(projectRepo, branchName) {
    const { response, text } = await this.request(
      'GET',
      `/projects/${this._projectId(projectRepo)}/merge_requests?state=opened`
        + `&source_branch=${encodeURIComponent(branchName)}`
    );
    if (!response.ok) return null;
    const existing = JSON.parse(text).find(
      merge => merge && merge.source_branch === branchName);
    return existing ? this._formatReview(existing) : null;
  }

  async createReviewRequest(projectRepo, ticketId, ticketTitle, branchName, description) {
    const { response, text } = await this.request(
      'POST',
      `/projects/${this._projectId(projectRepo)}/merge_requests`,
      {
        body: {
          source_branch: branchName,
          target_branch: this._baseBranch(projectRepo),
          title: `[Ticket #${ticketId}] ${ticketTitle}`,
          description: description || '',
        },
      }
    );
    if (response.ok) return this._formatReview(JSON.parse(text));
    if ((response.status === 400 || response.status === 409)
        && /already exists/i.test(text)) {
      const existing = await this._findReview(projectRepo, branchName);
      if (existing) return existing;
    }
    throw new ValidationError(`Failed to create review request: HTTP ${response.status}`);
  }

  async listReviewRequests(projectRepo) {
    const base = `/projects/${this._projectId(projectRepo)}/merge_requests`
      + '?state=opened&per_page=100';
    const reviews = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { response, text } = await this.request('GET', `${base}&page=${page}`);
      if (!response.ok) {
        throw new ValidationError(
          `Failed to list review requests: HTTP ${response.status}`);
      }
      const batch = JSON.parse(text);
      reviews.push(...batch);
      if (batch.length < 100) break;
    }
    return reviews
      .filter(merge => merge && String(merge.source_branch || '')
        .startsWith('vibecode/ticket-'))
      .map(merge => this._formatReview(merge));
  }

  async getReviewRequest(projectRepo, reviewNumber) {
    const { response, text } = await this.request(
      'GET',
      `/projects/${this._projectId(projectRepo)}/merge_requests/`
        + encodeURIComponent(reviewNumber)
    );
    if (!response.ok) {
      throw new ValidationError(`Failed to read review request: HTTP ${response.status}`);
    }
    const data = JSON.parse(text);
    if (!data.source_branch || !data.sha) return null;
    return {
      number: data.iid,
      branch: data.source_branch,
      headSha: data.sha,
      url: data.web_url,
      state: reviewState(data.state),
      merged: data.state === 'merged',
      // A squash merge stores the merged commit in `squash_commit_sha`; mirror
      // the merge path so the revert can pin the commit that actually landed.
      mergeCommitSha: data.merge_commit_sha || data.squash_commit_sha || null,
      baseBranch: data.target_branch || null,
      baseSha: data.diff_refs?.base_sha || null,
      mergeable: data.has_conflicts == null ? null : !data.has_conflicts,
      mergeableState: data.detailed_merge_status || data.merge_status || null,
    };
  }

  /**
   * fg-159: publish or update one marker-keyed QA report note on a merge
   * request. Notes are provider-neutral comment records and can be updated in
   * place on rerun.
   */
  async publishReviewReport(projectRepo, reviewNumber, { marker, headSha, body }) {
    const projectId = this._projectId(projectRepo);
    const number = encodeURIComponent(reviewNumber);
    const expected = String(headSha || '').trim().toLowerCase();
    if (!marker || !body || !expected) {
      throw new ValidationError('marker, body and headSha are required');
    }
    for (let page = 1; page <= 10; page += 1) {
      const { response, text } = await this.request(
        'GET',
        `/projects/${projectId}/merge_requests/${number}/notes`
          + `?per_page=100&page=${page}`
      );
      if (!response.ok) {
        throw new ValidationError(
          `Failed to list review notes: HTTP ${response.status}`);
      }
      const notes = JSON.parse(text);
      if (!Array.isArray(notes) || notes.length === 0) break;
      const existing = notes.find((note) => (
        note && typeof note.body === 'string' && note.body.startsWith(marker)
      ));
      if (existing) {
        const updated = await this.request(
          'PUT',
          `/projects/${projectId}/merge_requests/${number}/notes/`
            + encodeURIComponent(existing.id),
          { body: { body } }
        );
        if (!updated.response.ok) {
          throw new ValidationError(
            `Failed to update review report: HTTP ${updated.response.status}`);
        }
        const note = JSON.parse(updated.text);
        return { reviewId: note.id || existing.id, updated: true };
      }
      if (notes.length < 100) break;
    }
    const review = await this.getReviewRequest(projectRepo, reviewNumber);
    if (!review || String(review.headSha || '').toLowerCase() !== expected) {
      throw new ConflictError(
        `Review head moved from ${expected} to ${(review && review.headSha) || 'unknown'}`);
    }
    const created = await this.request(
      'POST',
      `/projects/${projectId}/merge_requests/${number}/notes`,
      { body: { body } }
    );
    if (!created.response.ok) {
      throw new ValidationError(
        `Failed to publish review report: HTTP ${created.response.status}`);
    }
    const note = JSON.parse(created.text);
    return { reviewId: note.id, updated: false };
  }

  /**
   * fg-36d2 (FR9): open a revert MR for a merged merge request. GitLab's
   * revert API commits to a target branch, so the revert is created on a
   * fresh `vibecode/revert-*` branch and merged through a normal MR; the base
   * branch is never rewritten or pushed directly.
   */
  async revertReview(projectRepo, reviewNumber, {
    expectedMergeCommitSha = null,
  } = {}) {
    const review = await this.getReviewRequest(projectRepo, reviewNumber);
    if (!review || review.state !== 'merged') {
      throw new ConflictError('GitLab can only revert a merged merge request');
    }
    const mergeCommitSha = review.mergeCommitSha;
    if (!mergeCommitSha) {
      throw new ValidationError('GitLab did not return the merge commit SHA');
    }
    if (expectedMergeCommitSha
        && String(expectedMergeCommitSha).toLowerCase()
          !== String(mergeCommitSha).toLowerCase()) {
      throw new ConflictError(
        'The merge commit moved; refresh the incident and retry',
        { expectedMergeCommitSha, mergeCommitSha });
    }

    const baseBranch = review.baseBranch || this._baseBranch(projectRepo);
    const branch = `vibecode/revert-${reviewNumber}-${mergeCommitSha.slice(0, 7)}`;
    const projectId = this._projectId(projectRepo);
    let createdBranch = false;
    try {
      const branchResponse = await this.request(
        'POST',
        `/projects/${projectId}/repository/branches`,
        { body: { branch, ref: baseBranch } }
      );
      if (branchResponse.response.ok) {
        createdBranch = true;
      } else if (![400, 409].includes(branchResponse.response.status)) {
        throw classifyGitlabRevert(branchResponse.response.status, branchResponse.text);
      } else {
        const existing = await this._findReview(projectRepo, branch);
        if (existing) {
          return {
            reverted: true,
            url: existing.url,
            number: existing.number,
            mergeCommitSha,
            revertCommitSha: null,
            branch,
            idempotent: true,
          };
        }
        throw classifyGitlabRevert(
          branchResponse.response.status, branchResponse.text);
      }

      const revertResponse = await this.request(
        'POST',
        `/projects/${projectId}/repository/commits/`
          + `${encodeURIComponent(mergeCommitSha)}/revert`,
        { body: { branch } }
      );
      if (!revertResponse.response.ok) {
        throw classifyGitlabRevert(
          revertResponse.response.status, revertResponse.text);
      }
      const revertCommit = JSON.parse(revertResponse.text);

      const mrResponse = await this.request(
        'POST',
        `/projects/${projectId}/merge_requests`,
        {
          body: {
            source_branch: branch,
            target_branch: baseBranch,
            title: `Revert merge request !${reviewNumber}`,
            description: `Reverts the merge of !${reviewNumber} `
              + `(${mergeCommitSha}).`,
          },
        }
      );
      if (!mrResponse.response.ok) {
        if ([400, 409].includes(mrResponse.response.status)
            && /already exists/i.test(mrResponse.text)) {
          const existing = await this._findReview(projectRepo, branch);
          if (existing) {
            return {
              reverted: true,
              url: existing.url,
              number: existing.number,
              mergeCommitSha,
              revertCommitSha: revertCommit.id || null,
              branch,
              idempotent: true,
            };
          }
        }
        throw classifyGitlabRevert(
          mrResponse.response.status, mrResponse.text);
      }
      const mergeRequest = this._formatReview(JSON.parse(mrResponse.text));
      return {
        reverted: true,
        url: mergeRequest.url,
        number: mergeRequest.number,
        mergeCommitSha,
        revertCommitSha: revertCommit.id || null,
        branch,
      };
    } catch (error) {
      if (createdBranch) {
        try {
          await this.deleteBranch(projectRepo, branch);
        } catch {
          // Leave the branch for inspection if cleanup fails.
        }
      }
      if (error instanceof ConflictError
          || error instanceof ValidationError) {
        throw error;
      }
      throw classifyGitlabRevert(null, error && error.message);
    }
  }

  /**
   * fg-36c: GitLab exposes one head pipeline per MR, not named checks. The
   * pipeline is reported as a single check named `pipeline`, so a project can
   * require it (or require every reported check, the default).
   */
  async getReviewChecks(projectRepo, reviewNumber) {
    let response;
    let text;
    try {
      ({ response, text } = await this.request(
        'GET',
        `/projects/${this._projectId(projectRepo)}/merge_requests/`
          + encodeURIComponent(reviewNumber)
      ));
    } catch (error) {
      throw new MergeError(
        `GitLab could not read review checks: ${error.message || 'network error'}`,
        { retryable: true }
      );
    }
    if (!response.ok) {
      throw new MergeError(
        `Failed to read review checks: HTTP ${response.status}`,
        { retryable: isRetryableStatus(response.status, text), providerStatus: response.status }
      );
    }
    const data = JSON.parse(text);
    const pipeline = data.head_pipeline;
    const checks = pipeline ? [{
      name: 'pipeline',
      state: pipelineState(pipeline.status),
      source: 'pipeline',
      url: pipeline.web_url || null,
    }] : [];
    const state = checks.some(check => check.state === 'failure')
      ? 'failure'
      : checks.some(check => check.state === 'pending')
        ? 'pending'
        : checks.length > 0 ? 'success' : 'none';
    return {
      headSha: data.sha || null,
      state,
      checks,
      total: checks.length,
    };
  }

  /**
   * fg-36c: merge the MR. GitLab pins the head with `sha`; `squash` toggles the
   * squash method. Rebase is not a GitLab merge method, so it fails as an
   * unsupported policy rather than silently using a different method.
   */
  /**
   * fg-36d1: read the commit statuses attached to an arbitrary commit (the
   * recorded merge commit). GitLab exposes per-commit statuses rather than
   * GitHub-style check runs; the aggregate blocks on a failure or pending.
   */
  async getCommitChecks(projectRepo, commitSha) {
    const sha = String(commitSha || '').trim();
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
      throw new ValidationError('A valid commit SHA is required');
    }
    const statuses = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      let response;
      let text;
      try {
        ({ response, text } = await this.request(
          'GET',
          `/projects/${this._projectId(projectRepo)}/repository/commits/`
            + `${encodeURIComponent(sha)}/statuses?per_page=100&page=${page}`
        ));
      } catch (error) {
        throw new MergeError(
          `GitLab could not read commit checks: ${error.message || 'network error'}`,
          { retryable: true }
        );
      }
      if (!response.ok) {
        throw new MergeError(
          `Failed to read commit checks: HTTP ${response.status}`,
          {
            retryable: isRetryableStatus(response.status, text),
            providerStatus: response.status,
          }
        );
      }
      const batch = JSON.parse(text);
      if (Array.isArray(batch)) statuses.push(...batch);
      const next = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('x-next-page')
        : null;
      if (!next || !String(next).trim()) break;
      if (page === MAX_PAGES) {
        throw new ValidationError(
          'GitLab returned too many commit statuses; refusing to truncate');
      }
    }
    const checks = dedupeCommitStatuses(statuses);
    return {
      commitSha: sha,
      state: aggregateStates(checks),
      checks,
      total: checks.length,
    };
  }

  /**
   * fg-123 (fg-114 D1): read the deployment for a commit/environment from the
   * GitLab Deployments API. A missing deployment stays pending until the
   * verifier deadline; a failed/canceled deployment fails the gate.
   */
  async getDeploymentStatus(projectRepo, commitSha, environment) {
    const sha = String(commitSha || '').trim();
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
      throw new ValidationError('A valid commit SHA is required');
    }
    const env = String(environment || '').trim();
    if (!env) throw new ValidationError('A deployment environment is required');

    const query = new URLSearchParams({
      per_page: '100',
      order_by: 'created_at',
      sort: 'desc',
      environment: env,
    });
    const deployments = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      let response;
      let text;
      try {
        ({ response, text } = await this.request(
          'GET',
          `/projects/${this._projectId(projectRepo)}/deployments?${query}&page=${page}`
        ));
      } catch (error) {
        throw new MergeError(
          `GitLab could not read deployment status: ${error.message || 'network error'}`,
          { retryable: true }
        );
      }
      if (!response.ok) {
        throw new MergeError(
          `Failed to read deployment status: HTTP ${response.status}`,
          {
            retryable: isRetryableStatus(response.status, text),
            providerStatus: response.status,
          }
        );
      }
      let batch;
      try {
        batch = JSON.parse(text);
      } catch {
        throw new MergeError(
          'GitLab returned an invalid deployment response',
          { retryable: true }
        );
      }
      if (!Array.isArray(batch)) {
        throw new MergeError(
          'GitLab returned an invalid deployment response',
          { retryable: true }
        );
      }
      deployments.push(...batch);
      const next = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('x-next-page')
        : null;
      if (!next || !String(next).trim()) break;
      if (page === MAX_PAGES) {
        throw new ValidationError(
          'GitLab returned too many deployments; refusing to truncate');
      }
    }

    // GitLab's deployments endpoint has no SHA filter, so match the recorded
    // merge commit client-side. A newer deployment of another commit in the
    // same environment must not satisfy or fail this gate.
    const matching = deployments.filter(deployment => (
      String(deployment && deployment.sha ? deployment.sha : '')
        .trim().toLowerCase() === sha.toLowerCase()
      && String(deployment && deployment.environment
        ? deployment.environment.name || ''
        : '').trim().toLowerCase() === env.toLowerCase()
    ));
    const deployment = newestDeployment(matching);
    if (!deployment) {
      return {
        commitSha: sha,
        environment: env,
        state: 'missing',
        deploymentId: null,
        statusId: null,
        url: null,
        updatedAt: null,
      };
    }
    return {
      commitSha: sha,
      environment: deployment.environment.name || env,
      state: normalizeDeploymentState(deployment.status),
      deploymentId: deployment.id == null ? null : deployment.id,
      statusId: null,
      url: safeReviewUrl(
        deployment.environment && deployment.environment.external_url
          ? deployment.environment.external_url
          : null
      ),
      updatedAt: deployment.updated_at || deployment.created_at || null,
    };
  }

  async mergeReview(projectRepo, reviewNumber, {
    method = 'squash',
    expectedHeadSha = null,
    commitTitle = null,
    commitMessage = null,
  } = {}) {
    const mergeMethod = method;
    if (mergeMethod === 'rebase') {
      throw new MergeBlockedError(
        'GitLab does not support a rebase merge method; use merge or squash',
        { state: 'unsupported', mergeMethod });
    }
    if (mergeMethod !== 'merge' && mergeMethod !== 'squash') {
      throw new MergeBlockedError(
        `GitLab does not support the ${mergeMethod} merge method`,
        { state: 'unsupported', mergeMethod });
    }
    const body = {
      squash: mergeMethod === 'squash',
      ...(expectedHeadSha ? { sha: expectedHeadSha } : {}),
      ...(commitTitle ? { merge_commit_message: commitMessage || commitTitle } : {}),
    };
    let response;
    let text;
    try {
      ({ response, text } = await this.request(
        'PUT',
        `/projects/${this._projectId(projectRepo)}/merge_requests/`
          + encodeURIComponent(reviewNumber) + '/merge',
        { body }
      ));
    } catch (error) {
      // The request may have reached GitLab; a retry is safe because the
      // pinned head makes a repeated merge a no-op or a blocked verdict.
      throw new MergeError(
        `GitLab could not merge the review: ${error.message || 'network error'}`,
        { retryable: true }
      );
    }
    if (!response.ok) {
      if ([400, 405, 406, 409, 422].includes(response.status)) {
        if (/sha|head/i.test(text) && /(match|modified|changed)/i.test(text)) {
          throw new MergeHeadMovedError(
            'GitLab rejected the merge because the head moved',
            { providerStatus: response.status });
        }
        throw new MergeBlockedError(mergeErrorText(response.status, text), {
          providerStatus: response.status,
          state: 'blocked',
        });
      }
      throw new MergeError(
        `GitLab could not merge the review (HTTP ${response.status})`,
        {
          retryable: isRetryableStatus(response.status, text),
          providerStatus: response.status,
        }
      );
    }
    const data = JSON.parse(text);
    const sha = data.merge_commit_sha || data.squash_commit_sha || null;
    if (data.state !== 'merged' && !sha) {
      throw new MergeBlockedError(
        `GitLab did not merge the review: ${data.state || 'unknown state'}`,
        { state: 'blocked' });
    }
    return { merged: true, sha, message: null, method: mergeMethod };
  }

  async getReviewDiff(projectRepo, reviewNumber) {
    const { response, text } = await this.request(
      'GET',
      `/projects/${this._projectId(projectRepo)}/merge_requests/`
        + encodeURIComponent(reviewNumber) + '/changes'
    );
    if (!response.ok) {
      throw new ValidationError(`Failed to read review diff: HTTP ${response.status}`);
    }
    return {
      files: parseChanges(JSON.parse(text)),
      prNumber: Number(reviewNumber),
    };
  }

  verifyWebhook(headers, rawBody, secret) {
    return verifySharedSecret(webhookHeader(headers, 'x-gitlab-token'), secret);
  }

  normalizeWebhookEvent(headers, payload) {
    const event = webhookHeader(headers, 'x-gitlab-event');
    if (!event || String(event).toLowerCase() !== MERGE_REQUEST_EVENT) return null;
    if (!payload || typeof payload !== 'object' || payload.object_kind !== 'merge_request') {
      return null;
    }
    const state = mergeRequestState(payload.object_attributes && payload.object_attributes.action,
      payload.object_attributes);
    if (!state) return null;
    const action = payload.object_attributes.action;
    const fields = mergeRequestFields(payload);
    return {
      deliveryId: webhookHeader(headers, 'x-gitlab-event-uuid'),
      event: 'merge_request',
      action,
      ...fields,
      reviewedSha: fields.headSha,
      state,
      reviewDecision: reviewDecisionFor(action),
    };
  }
}

function createProvider(config) {
  return new GitLabGitProvider(config);
}

module.exports = { GitLabGitProvider, createProvider };
