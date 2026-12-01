const { GitHubAPI } = require('./api');
const { validatePAT, validateRepoAccess, parseRepoUrl } = require('./auth');
const { createTicketBranch, deleteTicketBranch, listTicketBranches } = require('./branch');
const { createTicketPR, listTicketPRs } = require('./pr');
const {
  ConflictError,
  ReviewConflictError,
  ReviewUpdateError,
} = require('../../errors/HttpError');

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
      retryable: status === 429 || (typeof status === 'number' && status >= 500),
      providerStatus: status || null,
    }
  );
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
    };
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
