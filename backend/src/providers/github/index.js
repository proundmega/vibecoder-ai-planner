const { GitHubAPI } = require('./api');
const { validatePAT, validateRepoAccess, parseRepoUrl } = require('./auth');
const { createTicketBranch, deleteTicketBranch, listTicketBranches } = require('./branch');
const { createTicketPR, listTicketPRs } = require('./pr');
const { ReviewConflictError } = require('../../errors/HttpError');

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
   * The expected head SHA pins the reviewed commit; a conflict is surfaced as
   * a structured ReviewConflictError.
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
      const status = error?.status || error?.statusCode;
      if (status === 409 || status === 422) {
        throw new ReviewConflictError(
          `GitHub could not update the review branch: ${error.message}`);
      }
      throw error;
    }
  }

  async getPRDiff(projectRepo, prNumber) {
    const parsed = this.constructor.parseRepoUrl(projectRepo.repoUrl);
    const files = await this.api.listPRFiles(parsed.owner, parsed.repo, prNumber);
    return { files, prNumber };
  }
}

module.exports = { GitHubProvider };
