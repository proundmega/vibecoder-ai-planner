const { GitHubProvider } = require('../github');
const {
  getCapabilities, webhookHeader, verifyHmacSha256,
} = require('./GitProvider');
const { ValidationError } = require('../../errors/HttpError');

const PULL_REQUEST_ACTIONS = new Set([
  'opened', 'reopened', 'ready_for_review', 'synchronize', 'converted_to_draft',
]);
const REVIEW_DECISIONS = new Set(['approved', 'changes_requested', 'commented']);

function repositoryName(repository) {
  if (!repository) return null;
  const owner = repository.owner && repository.owner.login;
  return repository.full_name || (owner && repository.name
    ? `${owner}/${repository.name}` : null);
}

function pullRequestState(action, pullRequest) {
  if (!pullRequest) return null;
  if (action === 'closed') return pullRequest.merged ? 'merged' : 'closed';
  // A sync/edit delivered after close must not reopen a terminal PR (NFR2).
  const state = String(pullRequest.state || '').toLowerCase();
  if (pullRequest.merged || state === 'closed') return null;
  if (action === 'converted_to_draft') return 'draft';
  if (PULL_REQUEST_ACTIONS.has(action)) return pullRequest.draft ? 'draft' : 'open';
  return null;
}

function pullRequestFields(payload) {
  const pullRequest = payload.pull_request || {};
  const head = pullRequest.head || {};
  const base = pullRequest.base || {};
  return {
    eventAt: pullRequest.updated_at || null,
    repository: repositoryName(payload.repository),
    number: Number.isInteger(pullRequest.number) ? pullRequest.number : null,
    url: pullRequest.html_url || null,
    headBranch: head.ref || null,
    headSha: head.sha || null,
    baseBranch: base.ref || null,
  };
}

function normalizePullRequest(deliveryId, payload) {
  const state = pullRequestState(payload.action, payload.pull_request);
  if (!state) return null;
  const fields = pullRequestFields(payload);
  return {
    deliveryId,
    event: 'pull_request',
    action: payload.action,
    ...fields,
    reviewedSha: fields.headSha,
    state,
    reviewDecision: null,
  };
}

function normalizePullRequestReview(deliveryId, payload) {
  if (payload.action !== 'submitted') return null;
  const review = payload.review;
  if (!review || !REVIEW_DECISIONS.has(review.state)) return null;
  const fields = pullRequestFields(payload);
  return {
    deliveryId,
    event: 'pull_request_review',
    action: payload.action,
    ...fields,
    eventAt: review.submitted_at || fields.eventAt,
    reviewedSha: review.commit_id || null,
    reviewBody: typeof review.body === 'string' && review.body.trim() !== ''
      ? review.body : null,
    state: 'review',
    reviewDecision: review.state,
  };
}

/**
 * GitHub implementation of the provider-neutral contract.
 *
 * It wraps the existing GitHubProvider so `/github` callers keep the exact
 * behaviour and response shapes; only the entry point is provider-neutral.
 */
class GitHubGitProvider {
  constructor(config) {
    const credential = typeof config === 'string' || config == null
      ? config
      : config.credential;
    this.id = 'github';
    this.capabilities = getCapabilities('github');
    this.token = credential;
    this.config = typeof config === 'object' && config !== null
      ? { ...config }
      : { credential };
    this.provider = new GitHubProvider(credential);
  }

  parseRepoUrl(repoUrl) {
    return GitHubProvider.parseRepoUrl(repoUrl);
  }

  async validateRepoAccess(repoUrl, credential = this.token) {
    const parsed = this.parseRepoUrl(repoUrl);
    return GitHubProvider.validateRepoAccess(credential, parsed.owner, parsed.repo);
  }

  async validateCredential(credential = this.token) {
    return GitHubProvider.validatePAT(credential);
  }

  async getDefaultBranch(repoUrl) {
    const validation = await this.validateRepoAccess(repoUrl);
    if (!validation || validation.accessible === false || !validation.defaultBranch) {
      throw new ValidationError('Repository is not accessible');
    }
    return validation.defaultBranch;
  }

  getCloneUrl(repoUrl) {
    const parsed = this.parseRepoUrl(repoUrl);
    return `https://github.com/${parsed.owner}/${parsed.repo}.git`;
  }

  async getFileContent(projectRepo, path, ref) {
    return this.provider.getFileContent(projectRepo, path, ref);
  }

  async createBranch(projectRepo, ticketId, ticketTitle) {
    return this.provider.createBranch(projectRepo, ticketId, ticketTitle);
  }

  async deleteBranch(projectRepo, branchName) {
    return this.provider.deleteBranch(projectRepo, branchName);
  }

  async listBranches(projectRepo) {
    return this.provider.listBranches(projectRepo);
  }

  async createReviewRequest(projectRepo, ticketId, ticketTitle, branchName, description) {
    return this.provider.createPR(projectRepo, ticketId, ticketTitle, branchName, description);
  }

  async listReviewRequests(projectRepo) {
    return this.provider.listPRs(projectRepo);
  }

  async getReviewRequest(projectRepo, reviewNumber) {
    if (typeof this.provider.getReviewRequest !== 'function') return null;
    return this.provider.getReviewRequest(projectRepo, reviewNumber);
  }

  async publishReviewReport(projectRepo, reviewNumber, report) {
    if (typeof this.provider.publishReviewReport !== 'function') return null;
    return this.provider.publishReviewReport(projectRepo, reviewNumber, report);
  }

  async updateReviewBranch(projectRepo, reviewNumber, options) {
    if (typeof this.provider.updateReviewBranch !== 'function') return null;
    return this.provider.updateReviewBranch(projectRepo, reviewNumber, options);
  }

  async getReviewChecks(projectRepo, reviewNumber) {
    if (typeof this.provider.getReviewChecks !== 'function') return null;
    return this.provider.getReviewChecks(projectRepo, reviewNumber);
  }

  async getCommitChecks(projectRepo, commitSha) {
    if (typeof this.provider.getCommitChecks !== 'function') return null;
    return this.provider.getCommitChecks(projectRepo, commitSha);
  }

  async getDeploymentStatus(projectRepo, commitSha, environment) {
    if (typeof this.provider.getDeploymentStatus !== 'function') return null;
    return this.provider.getDeploymentStatus(projectRepo, commitSha, environment);
  }

  async mergeReview(projectRepo, reviewNumber, options) {
    if (typeof this.provider.mergeReview !== 'function') return null;
    return this.provider.mergeReview(projectRepo, reviewNumber, options);
  }

  async revertReview(projectRepo, reviewNumber, options) {
    if (typeof this.provider.revertReview !== 'function') return null;
    return this.provider.revertReview(projectRepo, reviewNumber, options);
  }

  async getReviewDiff(projectRepo, reviewNumber) {
    return this.provider.getPRDiff(projectRepo, reviewNumber);
  }

  verifyWebhook(headers, rawBody, secret) {
    return verifyHmacSha256(
      rawBody,
      secret,
      webhookHeader(headers, 'x-hub-signature-256')
    );
  }

  normalizeWebhookEvent(headers, payload) {
    const event = webhookHeader(headers, 'x-github-event');
    if (!event || !payload || typeof payload !== 'object') return null;
    const deliveryId = webhookHeader(headers, 'x-github-delivery');
    if (event === 'pull_request') return normalizePullRequest(deliveryId, payload);
    if (event === 'pull_request_review') {
      return normalizePullRequestReview(deliveryId, payload);
    }
    return null;
  }
}

function createProvider(config) {
  return new GitHubGitProvider(config);
}

module.exports = { GitHubGitProvider, createProvider };
