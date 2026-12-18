const GitProjectService = require('./GitProjectService');
const DefaultReviewGateService = require('./ReviewGateService');

/**
 * fg-36a2 (FR2): normalize the provider's review mergeability state.
 *
 * `state` is authoritative. `mergeable` is the provider's boolean: GitHub's
 * full mergeability verdict, but only the conflict signal on GitLab
 * (`!has_conflicts`), so a consumer must gate on `state`, not `mergeable`.
 *
 * GitHub reports `mergeable` (true/false/null) and `mergeable_state`
 * (`clean`, `dirty`, `behind`, `blocked`, `unstable`, `draft`, `unknown`, ...).
 * GitLab reports `has_conflicts` plus `detailed_merge_status`/`merge_status`
 * (`mergeable`, `not_mergeable`, `need_rebase`, `ci_must_pass`, ...). A provider
 * without a review-state API (or a missing PR) is `unsupported`.
 *
 * GitHub computes mergeability asynchronously: a `null`/`unknown` result is
 * retryable and the caller should back off and ask again. An unrecognized
 * GitLab state is never treated as clean.
 */

const GITHUB_STATES = Object.freeze({
  clean: 'clean',
  dirty: 'conflict',
  behind: 'behind',
  blocked: 'blocked',
  unstable: 'unstable',
  draft: 'draft',
  has_hooks: 'blocked',
  unknown: 'unknown',
});

const GITLAB_STATES = Object.freeze({
  mergeable: 'clean',
  can_be_merged: 'clean',
  conflict: 'conflict',
  need_rebase: 'behind',
  behind: 'behind',
  // Transient CI is retryable; a required check that failed is blocked.
  ci_must_pass: 'blocked',
  ci_still_running: 'unstable',
  external_status_checks: 'unstable',
  commits_status: 'unstable',
  status_checks_must_pass: 'blocked',
  blocked_status: 'blocked',
  merge_request_blocked: 'blocked',
  not_approved: 'blocked',
  discussions_not_resolved: 'blocked',
  requested_changes: 'blocked',
  security_policy: 'blocked',
  policies_denied: 'blocked',
  jira_association_missing: 'blocked',
  title_regex: 'blocked',
  merge_time: 'blocked',
  draft_status: 'draft',
  // GitLab is still computing the mergeability.
  checking: 'unknown',
  unchecked: 'unknown',
  preparing: 'unknown',
  waiting_for_mergeability: 'unknown',
});

const GENERIC_CANNOT_MERGE = new Set([
  'not_mergeable',
  'cannot_be_merged',
  'cannot_be_merged_recheck',
]);

function rawState(review) {
  return typeof review.mergeableState === 'string'
    ? review.mergeableState.trim().toLowerCase()
    : null;
}

function isMerged(review) {
  return review.merged === true
    || review.state === 'merged'
    || rawState(review) === 'merged';
}

function gitlabState(review, raw) {
  if (raw && GENERIC_CANNOT_MERGE.has(raw)) {
    // `has_conflicts` is the only reliable discriminator for these generic
    // states; never turn them into clean.
    return review.mergeable === false ? 'conflict' : 'blocked';
  }
  if (raw && GITLAB_STATES[raw]) return GITLAB_STATES[raw];
  // An unrecognized GitLab state is unknown even when has_conflicts is false.
  if (review.mergeable === false) return 'conflict';
  return 'unknown';
}

function deriveState(review) {
  const provider = typeof review.provider === 'string'
    ? review.provider.trim().toLowerCase()
    : null;
  const raw = rawState(review);

  // A review that is already merged (or a GitHub PR that is closed and merged)
  // is not "unknown": the merge path uses this to reconcile the ticket instead
  // of attempting a second provider merge.
  if (isMerged(review)) return 'merged';

  if (raw) {
    if (provider === 'gitlab') return gitlabState(review, raw);
    const mapped = GITHUB_STATES[raw];
    if (mapped) return mapped;
    if (GENERIC_CANNOT_MERGE.has(raw)) {
      return review.mergeable === false ? 'conflict' : 'blocked';
    }
    // A state we do not know is not evidence that the PR is mergeable.
    return 'unknown';
  }

  // No raw state: the boolean is the only signal.
  if (review.mergeable === false) return 'conflict';
  if (review.mergeable === true) {
    // GitLab's boolean is conflict-only; it cannot prove mergeability.
    return provider === 'gitlab' ? 'unknown' : 'clean';
  }
  return 'unknown';
}

function normalize(review) {
  if (!review) {
    return {
      ticketId: null,
      reviewNumber: null,
      provider: null,
      state: 'unsupported',
      merged: false,
      mergeable: null,
      mergeableState: null,
      baseBranch: null,
      baseSha: null,
      // fg-138: the exact PR head branch lets the reviewer clone and pin the
      // reviewed SHA instead of guessing from the ticket branch.
      headRef: null,
      headSha: null,
      checkedAt: new Date().toISOString(),
    };
  }
  return {
    ticketId: review.ticketId == null ? null : Number(review.ticketId),
    reviewNumber: review.number == null ? null : Number(review.number),
    provider: review.provider || null,
    state: deriveState(review),
    merged: isMerged(review),
    mergeable: typeof review.mergeable === 'boolean' ? review.mergeable : null,
    mergeableState: rawState(review),
    baseBranch: review.baseBranch || null,
    baseSha: review.baseSha || null,
    headRef: review.branch || null,
    headSha: review.headSha || null,
    checkedAt: new Date().toISOString(),
  };
}

class MergeabilityService {
  constructor({ git = GitProjectService, reviewGate = DefaultReviewGateService } = {}) {
    this.git = git;
    this.reviewGate = reviewGate;
  }

  normalize(review) {
    return normalize(review);
  }

  async check(projectId, ticketId, options = {}) {
    const { includeReviewGate = true, ...gitOptions } = options || {};
    const review = await this.git.getReviewRequest(
      projectId, ticketId, gitOptions);
    if (!review) {
      return {
        ...normalize(null),
        ticketId: Number(ticketId),
      };
    }
    const result = normalize(review);
    if (includeReviewGate && this.reviewGate && typeof this.reviewGate.evaluate === 'function'
        && result.headSha) {
      result.reviewGate = await this.reviewGate.evaluate(
        projectId, ticketId, result.headSha);
    }
    return result;
  }
}

const service = new MergeabilityService();
module.exports = service;
module.exports.MergeabilityService = MergeabilityService;
