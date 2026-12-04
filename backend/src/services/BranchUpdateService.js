const GitProjectService = require('./GitProjectService');
const MergeabilityService = require('./MergeabilityService');
const { getCapabilities } = require('../providers/git/GitProvider');
const {
  ValidationError,
  ConflictError,
  ReviewConflictError,
  ReviewUpdateError,
} = require('../errors/HttpError');

/**
 * fg-36b: update a review branch with the base before spending a review/fix
 * round.
 *
 * The backend delegates the update to the provider (GitHub "Update branch")
 * so published history is preserved and no local force-push is involved. The
 * reviewed head is pinned: a caller-supplied `expectedHeadSha` that no longer
 * matches is a conflict, not a silent update of a newer commit. GitLab has no
 * non-rewriting update API, so it fails closed and the agent updates the
 * branch locally in fg-36b2.
 *
 * `conflict` is returned as a structured result; the conflict classification
 * and fixer hand-off live in fg-36b2. `unknown`/`unstable` are retryable.
 *
 * A provider that cannot merge without rewriting history is reported as
 * `state: unsupported` rather than failing the run, so the agent chooses its
 * own safe path. Only an explicit conflict is `state: conflict`; any other
 * provider failure stays a 502 (`ReviewUpdateError`) so a rate limit is never
 * misreported as a conflict. A successful update whose mergeability did not
 * change yet (GitHub computes it asynchronously) is retryable.
 */

const UPDATABLE = new Set(['behind', 'conflict', 'unstable']);
const RETRYABLE = new Set(['unknown', 'unstable']);
const DEFAULT_POLL_ATTEMPTS = 3;
const MAX_POLL_ATTEMPTS = 10;
const DEFAULT_POLL_SECONDS = 2;
const MIN_POLL_SECONDS = 1;
const MAX_POLL_SECONDS = 10;
const MAX_POLL_TOTAL_SECONDS = 20;

function pollAttempts() {
  const value = parseInt(process.env.MERGE_UPDATE_POLL_ATTEMPTS, 10);
  if (!Number.isFinite(value)) return DEFAULT_POLL_ATTEMPTS;
  return Math.max(1, Math.min(MAX_POLL_ATTEMPTS, value));
}

function pollSeconds() {
  const value = parseInt(process.env.MERGE_UPDATE_POLL_SECONDS, 10);
  if (!Number.isFinite(value)) return DEFAULT_POLL_SECONDS;
  return Math.max(MIN_POLL_SECONDS, Math.min(MAX_POLL_SECONDS, value));
}

function canUpdate(providerId) {
  if (!providerId) return true;
  try {
    return getCapabilities(providerId).supportsBranchUpdate === true;
  } catch {
    return true;
  }
}

function sameSha(left, right) {
  if (left == null || right == null) return true;
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

class BranchUpdateService {
  constructor(options = {}) {
    this.sleep = options.sleep
      || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async update(projectId, ticketId, {
    expectedHeadSha = null,
    provider = null,
  } = {}) {
    const before = await MergeabilityService.check(projectId, ticketId, {
      provider,
    });
    if (before.state === 'unsupported') {
      throw new ValidationError(
        'The provider does not support review branch updates');
    }
    if (expectedHeadSha && !sameSha(expectedHeadSha, before.headSha)) {
      throw new ConflictError('The review head moved; refresh and retry');
    }

    if (!UPDATABLE.has(before.state)) {
      return {
        updated: false,
        state: before.state,
        retryable: RETRYABLE.has(before.state),
        before,
        after: before,
      };
    }

    if (!canUpdate(before.provider)) {
      return {
        updated: false,
        state: 'unsupported',
        previousState: before.state,
        retryable: false,
        message: `The ${before.provider} provider cannot update a review branch `
          + 'without rewriting history; the agent updates it locally (fg-36b2)',
        before,
        after: before,
      };
    }

    try {
      const result = await GitProjectService.updateReviewBranch(
        projectId, ticketId, {
          provider,
          expectedHeadSha: before.headSha,
        });
      if (!result) {
        throw new ReviewUpdateError(
          'The provider reports branch-update support but returned no result');
      }
      // GitHub updates the branch asynchronously: the immediate re-read can
      // still report the old state. A failed re-read must not turn the
      // successful update into an error; fall back to `before` and report it.
      let polls = 0;
      let pollError = null;
      let after;
      try {
        after = await MergeabilityService.check(projectId, ticketId, {
          provider,
        });
      } catch (error) {
        pollError = error.message;
        after = before;
      }
      const unchanged = () => after.state === before.state
        && sameSha(after.headSha, before.headSha);
      const seconds = pollSeconds();
      // Keep the whole poll budget below the route timeout even when the
      // attempts/seconds are configured high.
      const maxPolls = Math.min(
        pollAttempts() - 1,
        Math.floor(MAX_POLL_TOTAL_SECONDS / seconds)
      );
      while (!pollError && polls < maxPolls && unchanged()) {
        await this.sleep(seconds * 1000);
        polls += 1;
        try {
          after = await MergeabilityService.check(projectId, ticketId, {
            provider,
          });
        } catch (error) {
          pollError = error.message;
          break;
        }
      }
      const stillUnchanged = unchanged();
      return {
        updated: true,
        state: after.state,
        previousState: before.state,
        retryable: RETRYABLE.has(after.state) || stillUnchanged,
        headSha: after.headSha,
        message: result.message || null,
        polls,
        pollError,
        before,
        after,
      };
    } catch (error) {
      if (error instanceof ReviewConflictError
          || error.code === 'REVIEW_CONFLICT') {
        return {
          updated: false,
          state: 'conflict',
          previousState: before.state,
          retryable: false,
          headSha: before.headSha,
          error: error.message,
          before,
          after: before,
        };
      }
      throw error;
    }
  }
}

const service = new BranchUpdateService();
module.exports = service;
module.exports.BranchUpdateService = BranchUpdateService;
module.exports.pollAttempts = pollAttempts;
module.exports.pollSeconds = pollSeconds;
