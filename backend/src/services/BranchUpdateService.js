const GitProjectService = require('./GitProjectService');
const MergeabilityService = require('./MergeabilityService');
const {
  ValidationError,
  ConflictError,
  ReviewConflictError,
} = require('../errors/HttpError');

/**
 * fg-36b: update a review branch with the base before spending a review/fix
 * round.
 *
 * The backend delegates the update to the provider (GitHub "Update branch",
 * GitLab repository merge) so published history is preserved and no local
 * force-push is involved. The reviewed head is pinned: a caller-supplied
 * `expectedHeadSha` that no longer matches is a conflict, not a silent update
 * of a newer commit.
 *
 * `conflict` is returned as a structured result; the conflict classification
 * and fixer hand-off live in fg-36b2. `unknown`/`unstable` are retryable.
 */

const UPDATABLE = new Set(['behind', 'conflict', 'unstable']);
const RETRYABLE = new Set(['unknown', 'unstable']);

function sameSha(left, right) {
  if (left == null || right == null) return true;
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

class BranchUpdateService {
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

    try {
      const result = await GitProjectService.updateReviewBranch(
        projectId, ticketId, {
          provider,
          expectedHeadSha: before.headSha,
        });
      if (!result) {
        throw new ValidationError(
          'The provider does not support review branch updates');
      }
      const after = await MergeabilityService.check(projectId, ticketId, {
        provider,
      });
      return {
        updated: true,
        state: after.state,
        previousState: before.state,
        retryable: RETRYABLE.has(after.state),
        headSha: after.headSha,
        message: result.message || null,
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
