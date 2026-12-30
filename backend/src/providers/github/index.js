const { GitHubAPI } = require('./api');
const { validatePAT, validateRepoAccess, parseRepoUrl } = require('./auth');
const { createTicketBranch, deleteTicketBranch, listTicketBranches } = require('./branch');
const { createTicketPR, listTicketPRs } = require('./pr');
const {
  ConflictError,
  ReviewConflictError,
  ReviewUpdateError,
  ValidationError,
} = require('../../errors/HttpError');
const { isRetryableStatus } = require('../retryable');
const { safeReviewUrl } = require('../git/GitProvider');

const CONFLICT_MESSAGE = /merge conflict|cannot be merged/i;
const MOVED_HEAD_MESSAGE = /head branch (?:was |has been )?modified|expected_head_sha/i;

function updateErrorText(error) {
  const data = error && error.response ? error.response.data : null;
  const parts = [
    error && error.message,
    typeof data === 'string' ? data : data && data.message,
    ...(data && Array.isArray(data.errors)
      ? data.errors.map((entry) => (
        typeof entry === 'string' ? entry : entry && entry.message))
      : []),
  ];
  return parts.filter(Boolean).join(' ');
}

/**
 * fg-36b: an explicit conflict is the only provider failure that means
 * "the branches conflict". A head that moved between the pre-check and the
 * provider call is the same 409 the pre-check returns. Everything else keeps
 * its own meaning.
 */
function classifyUpdateError(error) {
  const status = error && (error.status || error.statusCode);
  const text = updateErrorText(error);
  if ((status === 409 || status === 422) && CONFLICT_MESSAGE.test(text)) {
    return new ReviewConflictError(
      `GitHub could not update the review branch: ${text.trim()}`);
  }
  if ((status === 409 || status === 422) && MOVED_HEAD_MESSAGE.test(text)) {
    return new ConflictError('The review head moved; refresh and retry');
  }
  return new ReviewUpdateError(
    `GitHub could not update the review branch`
      + `${status ? ` (HTTP ${status})` : ''}: ${text.trim() || 'unknown error'}`,
    {
      retryable: isRetryableStatus(status, text),
      providerStatus: status || null,
    }
  );
}

/**
 * fg-36c (FR5/FR7): normalize check runs, commit statuses and merge failures.
 *
 * A check run that has not completed is pending; an unknown conclusion fails
 * closed. Commit statuses are the legacy `success`/`pending`/`failure`/`error`
 * set. The caller decides which names are required; a missing required check
 * is the caller's failure, not a provider one.
 */
const PASSING_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
// GitHub treats neutral/skipped as passing for a required check, so they do
// not block a merge; a real failure or a pending run does.
const FAILING_CONCLUSIONS = new Set([
  'failure', 'timed_out', 'cancelled', 'action_required',
  'startup_failure', 'stale',
]);
const MERGE_REFUSED = /not mergeable|merge conflict|cannot be merged|head branch.*modified|base branch.*modified|sha.*does not match|workflow.*pending|required status/i;

function normalizeCheckRun(run) {
  if (!run) return null;
  let state;
  if (run.status !== 'completed') {
    state = 'pending';
  } else if (PASSING_CONCLUSIONS.has(run.conclusion)) {
    state = 'success';
  } else if (FAILING_CONCLUSIONS.has(run.conclusion)) {
    state = 'failure';
  } else {
    state = 'failure';
  }
  return {
    name: run.name || (run.app && run.app.name) || `check-${run.id}`,
    source: 'check_run',
    state,
    status: run.status || null,
    conclusion: run.conclusion || null,
    url: run.details_url || run.html_url || null,
  };
}

function normalizeCommitStatus(status) {
  if (!status) return null;
  const raw = String(status.state || '').toLowerCase();
  const state = raw === 'success' ? 'success' : raw === 'pending' ? 'pending' : 'failure';
  return {
    name: status.context || status.description || 'status',
    source: 'status',
    state,
    status: raw,
    conclusion: raw,
    url: status.target_url || null,
  };
}

function timeValue(value) {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * GitHub returns both lists newest first. Keep the newest item per name using
 * its attempt timestamp; when a timestamp is missing, keep the first (the API
 * order is the fallback). Check runs are merged after statuses so a check run
 * still wins over a status with the same name.
 *
 * A check run is keyed on when it *started*, not when it completed: a re-run
 * that is still in progress started after the older run finished, so
 * `completed_at || started_at` would let the older success hide the newest
 * pending attempt. Statuses are overwritten in place, so their update time is
 * the right key.
 */
function keepNewest(map, name, entry, timestamp) {
  const key = String(name).toLowerCase();
  const current = map.get(key);
  if (!current) {
    map.set(key, { entry, timestamp });
    return;
  }
  if (timestamp != null && current.timestamp != null
      && timestamp > current.timestamp) {
    map.set(key, { entry, timestamp });
  }
}

function dedupeChecks(checkRuns, statuses) {
  const statusesByName = new Map();
  for (const status of statuses) {
    const normalized = normalizeCommitStatus(status);
    if (!normalized) continue;
    keepNewest(statusesByName, normalized.name, normalized,
      timeValue(status.updated_at || status.created_at));
  }
  const runsByName = new Map();
  for (const run of checkRuns) {
    const normalized = normalizeCheckRun(run);
    if (!normalized) continue;
    keepNewest(runsByName, normalized.name, normalized,
      timeValue(run.started_at || run.created_at || run.completed_at));
  }
  const byName = new Map();
  for (const [key, value] of statusesByName) byName.set(key, value.entry);
  for (const [key, value] of runsByName) byName.set(key, value.entry);
  return [...byName.values()];
}

function aggregateCheckState(checks) {
  if (!checks.length) return 'none';
  if (checks.some(check => check.state === 'failure')) return 'failure';
  if (checks.some(check => check.state === 'pending')) return 'pending';
  return 'success';
}

function classifyMergeError(error) {
  if (error instanceof ConflictError) return error;
  const status = error && (error.status || error.statusCode);
  const text = updateErrorText(error);
  if ((status === 405 || status === 409 || status === 422)
      && (!text || MERGE_REFUSED.test(text))) {
    return new ConflictError(
      `GitHub could not merge the review: ${text.trim() || 'not mergeable'}`);
  }
  return new ReviewUpdateError(
    `GitHub could not merge the review`
      + `${status ? ` (HTTP ${status})` : ''}: ${text.trim() || 'unknown error'}`,
    {
      retryable: status == null || isRetryableStatus(status, text),
      providerStatus: status || null,
    }
  );
}

function classifyRevertError(error) {
  if (error instanceof ConflictError) return error;
  const status = error && (error.status || error.statusCode
    || (error.response && error.response.status));
  const text = updateErrorText(error);
  if (status === 400 || status === 409 || status === 422) {
    return new ConflictError(
      `GitHub could not revert the review: ${text.trim() || 'not revertible'}`);
  }
  return new ReviewUpdateError(
    `GitHub could not revert the review`
      + `${status ? ` (HTTP ${status})` : ''}: ${text.trim() || 'unknown error'}`,
    {
      retryable: status == null || isRetryableStatus(status, text),
      providerStatus: status || null,
    }
  );
}

function classifyChecksError(error, label = 'review checks') {
  // fg-111: an AppError is already classified; preserve its
  // details.retryable instead of re-wrapping it.
  if (error && error.statusCode) return error;
  const status = error && (error.status || error.statusCode);
  const text = updateErrorText(error);
  return new ReviewUpdateError(
    `GitHub could not read ${label}`
      + `${status ? ` (HTTP ${status})` : ''}: ${text.trim() || 'unknown error'}`,
    {
      retryable: status == null || isRetryableStatus(status, text),
      providerStatus: status || null,
    }
  );
}

function newestByTimestamp(items) {
  return (Array.isArray(items) ? items : [])
    .slice()
    .sort((left, right) => {
      const at = Date.parse(left && (left.updated_at || left.created_at)) || 0;
      const bt = Date.parse(right && (right.updated_at || right.created_at)) || 0;
      return bt - at;
    })[0] || null;
}

function normalizeDeploymentState(state) {
  const text = String(state || '').trim().toLowerCase();
  if (text === 'success') return 'success';
  if (['failure', 'error', 'inactive'].includes(text)) return 'failure';
  return text === '' ? 'missing' : 'pending';
}

class GitHubProvider {
  constructor(token) {
    this.token = token;
    this.api = new GitHubAPI(token);
  }

  static async validatePAT(token) {
    return validatePAT(token);
  }

  static async validateRepoAccess(token, owner, repo) {
    return validateRepoAccess(token, owner, repo);
  }

  static parseRepoUrl(repoUrl) {
    return parseRepoUrl(repoUrl);
  }

  async getFileContent(projectRepo, path, ref) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    return this.api.getFileContent(parsed.owner, parsed.repo, path, ref);
  }

  async createBranch(projectRepo, ticketId, ticketTitle) {
    return createTicketBranch(this.api, projectRepo, ticketId, ticketTitle);
  }

  async deleteBranch(projectRepo, branchName) {
    return deleteTicketBranch(this.api, projectRepo, branchName);
  }

  async listBranches(projectRepo) {
    return listTicketBranches(this.api, projectRepo);
  }

  async createPR(projectRepo, ticketId, ticketTitle, branchName, ticketDescription) {
    return createTicketPR(this.api, projectRepo, ticketId, ticketTitle, branchName, ticketDescription);
  }

  async listPRs(projectRepo) {
    return listTicketPRs(this.api, projectRepo);
  }

  async getReviewRequest(projectRepo, reviewNumber) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    const { data } = await this.api.retryWithBackoff(() =>
      this.api.octokit.pulls.get({
        owner: parsed.owner,
        repo: parsed.repo,
        pull_number: reviewNumber,
      }));
    if (!data?.head?.ref || !data?.head?.sha) {
      return null;
    }
    return {
      number: data.number,
      url: data.html_url,
      state: data.state,
      branch: data.head.ref,
      headSha: data.head.sha,
      baseBranch: data.base?.ref || null,
      baseSha: data.base?.sha || null,
      mergeable: typeof data.mergeable === 'boolean' ? data.mergeable : null,
      mergeableState: data.mergeable_state || null,
      merged: typeof data.merged === 'boolean' ? data.merged : null,
      mergeCommitSha: data.merge_commit_sha || null,
      nodeId: data.node_id || null,
    };
  }

  /**
   * fg-159: publish or update one marker-keyed review report (COMMENT-only).
   * A rerun reuses the existing review and updates its body so verdict changes
   * replace the old comment instead of leaving a stale report behind.
   */
  async publishReviewReport(projectRepo, reviewNumber, { marker, headSha, body }) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    const owner = parsed.owner;
    const repo = parsed.repo;
    const expected = String(headSha || '').trim().toLowerCase();
    if (!marker || !body || !expected) {
      throw new ValidationError('marker, body and headSha are required');
    }
    for (let page = 1; page <= 10; page += 1) {
      const { data: reviews } = await this.api.retryWithBackoff(() =>
        this.api.octokit.pulls.listReviews({
          owner, repo, pull_number: reviewNumber, per_page: 100, page,
        }));
      if (!Array.isArray(reviews) || reviews.length === 0) break;
      const existing = reviews.find((review) => (
        review
        && typeof review.body === 'string'
        && review.body.startsWith(marker)
        && String(review.commit_id || '').toLowerCase() === expected
      ));
      if (existing) {
        const { data: updated } = await this.api.retryWithBackoff(() =>
          this.api.octokit.pulls.updateReview({
            owner, repo, pull_number: reviewNumber,
            review_id: existing.id, body,
          }));
        return { reviewId: (updated && updated.id) || existing.id, updated: true };
      }
      if (reviews.length < 100) break;
    }
    const { data: pull } = await this.api.retryWithBackoff(() =>
      this.api.octokit.pulls.get({
        owner, repo, pull_number: reviewNumber,
      }));
    const head = pull && pull.head && pull.head.sha;
    if (!head || String(head).trim().toLowerCase() !== expected) {
      throw new ConflictError(
        `Review head moved from ${expected} to ${head || 'unknown'}`);
    }
    const { data: created } = await this.api.retryWithBackoff(() =>
      this.api.octokit.pulls.createReview({
        owner, repo, pull_number: reviewNumber,
        commit_id: expected, body, event: 'COMMENT',
      }));
    return { reviewId: created.id, updated: false };
  }

  /**
   * fg-36d2 (FR9): revert the merged review through a revert pull request.
   * The merge commit is pinned so a re-targeted PR is not reverted by mistake;
   * a non-merged or already-reverted review is a conflict.
   */
  async revertReview(projectRepo, reviewNumber, {
    expectedMergeCommitSha = null,
  } = {}) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    let pull;
    try {
      ({ data: pull } = await this.api.retryWithBackoff(() =>
        this.api.octokit.pulls.get({
          owner: parsed.owner,
          repo: parsed.repo,
          pull_number: reviewNumber,
        })));
    } catch (error) {
      throw classifyRevertError(error);
    }
    if (!pull || pull.merged !== true) {
      throw new ConflictError('GitHub can only revert a merged review');
    }
    const mergeCommitSha = pull.merge_commit_sha || null;
    if (expectedMergeCommitSha && mergeCommitSha
        && String(expectedMergeCommitSha).toLowerCase()
          !== String(mergeCommitSha).toLowerCase()) {
      throw new ConflictError(
        'The review merge commit moved; refresh the incident and retry',
        { expectedMergeCommitSha, mergeCommitSha });
    }
    if (!pull.node_id) {
      throw new ValidationError('GitHub did not return the review node id');
    }
    try {
      const revert = await this.api.revertPullRequest(
        parsed.owner, parsed.repo, pull.node_id);
      return {
        reverted: true,
        url: revert.url || null,
        number: revert.number == null ? null : Number(revert.number),
        mergeCommitSha,
        // The revert branch head is the revert commit; record it for the audit.
        revertCommitSha: revert.headRefOid || null,
        state: revert.state || null,
      };
    } catch (error) {
      throw classifyRevertError(error);
    }
  }

  /**
   * fg-36c (FR5): read the checks attached to the review head.
   *
   * Check runs and legacy commit statuses are both returned, normalized to
   * `success`/`pending`/`failure`. Pagination is bounded; a repository with
   * more than 1000 entries is refused rather than silently truncated.
   */
  async getReviewChecks(projectRepo, reviewNumber) {
    try {
      const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
      const { data: pull } = await this.api.retryWithBackoff(() =>
        this.api.octokit.pulls.get({
          owner: parsed.owner,
          repo: parsed.repo,
          pull_number: reviewNumber,
        }));
      const headSha = pull && pull.head && pull.head.sha;
      if (!headSha) {
        throw new ValidationError('The review request has no head SHA');
      }

      return { headSha, ...await this._checksFor(parsed, headSha) };
    } catch (error) {
      throw classifyChecksError(error);
    }
  }

  /**
   * fg-36d1: read the checks attached to an arbitrary commit (the merge
   * commit recorded by the queue). GitHub's check runs and legacy statuses
   * are both scoped to the SHA, so the same normalization/dedupe applies.
   */
  async getCommitChecks(projectRepo, commitSha) {
    try {
      const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
      const sha = String(commitSha || '').trim();
      if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
        throw new ValidationError('A valid commit SHA is required');
      }
      return { commitSha: sha, ...await this._checksFor(parsed, sha) };
    } catch (error) {
      throw classifyChecksError(error);
    }
  }

  /**
   * fg-114: read the deployment status for a commit and environment.
   * GitHub returns deployments newest-first; the newest deployment in the
   * requested environment wins, and its newest status is normalized. Missing
   * deployments/statuses stay pending until the verifier deadline.
   */
  async getDeploymentStatus(projectRepo, commitSha, environment) {
    try {
      const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
      const sha = String(commitSha || '').trim();
      if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
        throw new ValidationError('A valid commit SHA is required');
      }
      const env = String(environment || '').trim();
      if (!env) throw new ValidationError('A deployment environment is required');
      const deployments = await this._listAll(
        params => this.api.octokit.repos.listDeployments(params),
        'deployments',
        { owner: parsed.owner, repo: parsed.repo, ref: sha, environment: env },
      );
      const matching = deployments.filter((deployment) => (
        String(deployment && deployment.environment ? deployment.environment : '')
          .toLowerCase() === env.toLowerCase()
      ));
      const deployment = newestByTimestamp(matching);
      if (!deployment) {
        return {
          commitSha: sha, environment: env, state: 'missing',
          deploymentId: null, statusId: null, url: null, updatedAt: null,
        };
      }
      const statuses = await this._listAll(
        params => this.api.octokit.repos.listDeploymentStatuses(params),
        'statuses',
        { owner: parsed.owner, repo: parsed.repo, deployment_id: deployment.id },
      );
      const status = newestByTimestamp(statuses);
      return {
        commitSha: sha,
        environment: deployment.environment || env,
        state: normalizeDeploymentState(status && status.state),
        deploymentId: deployment.id || null,
        statusId: status && status.id ? status.id : null,
        url: safeReviewUrl((status && status.environment_url)
          || deployment.environment_url
          || null),
        updatedAt: (status && (status.updated_at || status.created_at))
          || deployment.updated_at
          || deployment.created_at
          || null,
      };
    } catch (error) {
      throw classifyChecksError(error, 'deployment status');
    }
  }

  async _checksFor(parsed, ref) {
    const checkRuns = await this._listAll(
      params => this.api.octokit.checks.listForRef(params),
      'check_runs',
      { owner: parsed.owner, repo: parsed.repo, ref },
    );
    const statuses = await this._listAll(
      params => this.api.octokit.repos.getCombinedStatusForRef(params),
      'statuses',
      { owner: parsed.owner, repo: parsed.repo, ref },
    );
    const checks = dedupeChecks(checkRuns, statuses);
    return {
      state: aggregateCheckState(checks),
      checks,
      total: checks.length,
    };
  }

  /**
   * fg-36c (FR7): merge the review request through GitHub.
   *
   * `expectedHeadSha` is sent as the provider's `sha` pin, so a head that
   * moved after the approval is refused atomically. A 405/409/422 is a
   * conflict (not mergeable, moved head, required check pending); a 5xx or
   * rate limit stays a retryable 502.
   */
  async mergeReview(projectRepo, reviewNumber, {
    method = 'squash',
    expectedHeadSha = null,
    commitTitle = null,
    commitMessage = null,
  } = {}) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    const params = {
      owner: parsed.owner,
      repo: parsed.repo,
      pull_number: reviewNumber,
      merge_method: method,
    };
    if (expectedHeadSha) params.sha = expectedHeadSha;
    if (commitTitle) params.commit_title = commitTitle;
    if (commitMessage) params.commit_message = commitMessage;

    try {
      const { data } = await this.api.retryWithBackoff(() =>
        this.api.octokit.pulls.merge(params));
      if (!data || data.merged !== true) {
        throw new ConflictError(
          (data && data.message) || 'GitHub refused the merge');
      }
      return {
        merged: true,
        sha: data.sha || null,
        message: data.message || null,
        method,
      };
    } catch (error) {
      throw classifyMergeError(error);
    }
  }

  async _listAll(request, key, params) {
    const all = [];
    for (let page = 1; page <= 10; page += 1) {
      const { data } = await this.api.retryWithBackoff(() =>
        request({ ...params, per_page: 100, page }));
      const items = data && Array.isArray(data[key]) ? data[key] : [];
      all.push(...items);
      if (items.length < 100) break;
      if (page === 10 && items.length === 100) {
        throw new ValidationError(
          `GitHub returned 1000 or more ${key}; refusing to truncate`);
      }
    }
    return all;
  }

  /**
   * fg-36b: merge the base branch into the PR head (GitHub's "Update branch").
   * The expected head SHA pins the reviewed commit. Only an explicit merge
   * conflict becomes a ReviewConflictError; a rate limit, a 5xx or a refused
   * update is a ReviewUpdateError so it is never misreported as a conflict.
   */
  async updateReviewBranch(projectRepo, reviewNumber, { expectedHeadSha = null } = {}) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    const params = {
      owner: parsed.owner,
      repo: parsed.repo,
      pull_number: reviewNumber,
    };
    if (expectedHeadSha) params.expected_head_sha = expectedHeadSha;
    try {
      const { data } = await this.api.retryWithBackoff(() =>
        this.api.octokit.pulls.updateBranch(params));
      return { updated: true, message: data?.message || null };
    } catch (error) {
      throw classifyUpdateError(error);
    }
  }

  async getPRDiff(projectRepo, prNumber) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    const files = await this.api.listPRFiles(parsed.owner, parsed.repo, prNumber);
    return { files, prNumber };
  }
}

module.exports = { GitHubProvider };
