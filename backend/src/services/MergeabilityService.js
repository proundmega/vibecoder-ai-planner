const GitProjectService = require('./GitProjectService');

/**
 * fg-36a2 (FR2): normalize the provider's review mergeability state.
 *
 * GitHub reports `mergeable` (true/false/null) and `mergeable_state`
 * (`clean`, `dirty`, `behind`, `blocked`, `unstable`, `draft`, `unknown`, ...).
 * GitLab reports `has_conflicts` plus `detailed_merge_status`/`merge_status`
 * (`mergeable`, `not_mergeable`, `need_rebase`, `ci_must_pass`, ...). A provider
 * without a review-state API (or a missing PR) is `unsupported`.
 *
 * GitHub computes mergeability asynchronously: a `null`/`unknown` result is
 * retryable and the caller should back off and ask again.
 */

const STATE_MAP = Object.freeze({
  // GitHub
  clean: 'clean',
  dirty: 'conflict',
  behind: 'behind',
  blocked: 'blocked',
  unstable: 'unstable',
  draft: 'draft',
  has_hooks: 'blocked',
  unknown: 'unknown',
  // GitLab
  mergeable: 'clean',
  can_be_merged: 'clean',
  not_mergeable: 'conflict',
  conflict: 'conflict',
  need_rebase: 'behind',
  blocked_status: 'blocked',
  ci_must_pass: 'blocked',
  discussions_not_resolved: 'blocked',
  not_approved: 'blocked',
  draft_status: 'draft',
  checking: 'unknown',
  unchecked: 'unknown',
});

function normalize(review) {
  if (!review) {
    return {
      ticketId: null,
      reviewNumber: null,
      provider: null,
      state: 'unsupported',
      mergeable: null,
      mergeableState: null,
      baseBranch: null,
      baseSha: null,
      headSha: null,
      checkedAt: new Date().toISOString(),
    };
  }
  const raw = typeof review.mergeableState === 'string'
    ? review.mergeableState.trim().toLowerCase()
    : null;
  let state = raw ? STATE_MAP[raw] : null;
  if (!state) {
    if (review.mergeable === true) state = 'clean';
    else if (review.mergeable === false) state = 'conflict';
    else state = 'unknown';
  }
  return {
    ticketId: review.ticketId == null ? null : Number(review.ticketId),
    reviewNumber: review.number == null ? null : Number(review.number),
    provider: review.provider || null,
    state,
    mergeable: typeof review.mergeable === 'boolean' ? review.mergeable : null,
    mergeableState: raw,
    baseBranch: review.baseBranch || null,
    baseSha: review.baseSha || null,
    headSha: review.headSha || null,
    checkedAt: new Date().toISOString(),
  };
}

class MergeabilityService {
  normalize(review) {
    return normalize(review);
  }

  async check(projectId, ticketId, options = {}) {
    const review = await GitProjectService.getReviewRequest(
      projectId, ticketId, options);
    if (!review) {
      return {
        ...normalize(null),
        ticketId: Number(ticketId),
      };
    }
    return normalize(review);
  }
}

const service = new MergeabilityService();
module.exports = service;
module.exports.MergeabilityService = MergeabilityService;
