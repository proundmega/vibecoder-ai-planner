const MergeabilityService = require('./MergeabilityService');
const FixDispatchService = require('./FixDispatchService');
const FixRequestService = require('./FixRequestService');
const ConflictClassifier = require('./ConflictClassifier');
const {
  ValidationError,
  ConflictError,
} = require('../errors/HttpError');

/**
 * fg-36b2 (FR4, first slice): turn an agent-reported merge conflict into a
 * decision.
 *
 * The agent is the only component that can enumerate conflicts, because that
 * needs a real merge; the backend owns the routing. A lockfile-only conflict
 * asks the agent to regenerate and retry (no fix round). A source conflict
 * goes through the same fix-request path as `request_changes`, anchored to the
 * completed review attempt, so the round cap, no-progress rule, escalation,
 * dispatch mode, lease and per-attempt idempotency all apply unchanged.
 *
 * The report is pinned: the attempt (and, when known, the provider head) must
 * agree with the head the agent merged. A moved head is a retry.
 */

const MAX_FEEDBACK = 4000;

const ACTIONS = Object.freeze({
  REGENERATE: 'regenerate',
  FIXER: 'fixer',
  ESCALATE: 'escalate',
  MANUAL: 'manual',
});

function sameSha(left, right) {
  if (left == null || right == null) return true;
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

function conflictFeedback({ sources, lockfiles, headSha }) {
  const lines = [
    `The review branch conflicts with the base branch`
      + `${headSha ? ` at ${headSha}` : ''}.`,
    'Merge the base and resolve these files, keeping the reviewed change:',
    ...sources.map((path) => `- ${path}`),
  ];
  if (lockfiles.length > 0) {
    lines.push(
      'Regenerate these lockfiles from their manifest instead of editing them:',
      ...lockfiles.map((path) => `- ${path}`)
    );
  }
  const text = lines.join('\n');
  return text.length > MAX_FEEDBACK ? `${text.slice(0, MAX_FEEDBACK - 3)}...` : text;
}

class ConflictHandoffService {
  constructor(options = {}) {
    this.mergeability = options.mergeability || MergeabilityService;
    this.fixRequests = options.fixRequests || FixRequestService;
    this.dispatch = options.dispatch || FixDispatchService;
  }

  /**
   * @param {string|number} ticketId
   * @param {object} input {@code headSha} (the merged commit), {@code files}
   * (repo-relative conflicting paths), {@code attemptId} (the completed
   * review, required for an automatic hand-off), {@code source}
   * (`reviewer` for an agent, `human` for a person) and {@code provider}.
   */
  async report(projectId, ticketId, {
    headSha = null,
    files = [],
    attemptId = null,
    source = 'reviewer',
    provider = null,
    actorId = null,
  } = {}) {
    const merge = await this.mergeability.check(projectId, ticketId, { provider });
    if (merge.state === 'unsupported') {
      throw new ValidationError(
        'This provider has no review request to merge; there is no conflict to report');
    }
    const reportedHead = headSha == null || headSha === ''
      ? null
      : String(headSha).trim().toLowerCase();
    if (reportedHead && !sameSha(reportedHead, merge.headSha)) {
      throw new ConflictError('The review head moved; refresh and retry');
    }
    const { state, lockfiles, sources } = ConflictClassifier.classify(files);
    const head = reportedHead || merge.headSha || null;
    const context = {
      state,
      headSha: head,
      baseSha: merge.baseSha || null,
      mergeState: merge.state || null,
      lockfiles,
      sources,
    };

    if (state === ConflictClassifier.STATES.LOCKFILE) {
      return { ...context, action: ACTIONS.REGENERATE };
    }
    if (state === ConflictClassifier.STATES.UNKNOWN) {
      return {
        ...context,
        action: ACTIONS.MANUAL,
        reason: 'no_conflict_files',
      };
    }

    // A reviewer hand-off is a fix request like any other: it must name the
    // completed review it belongs to, or the round cap, no-progress rule and
    // idempotency would be bypassed.
    let pin = null;
    if (attemptId) {
      pin = await this.fixRequests.resolveAttemptPin(ticketId, attemptId, {
        allowApproved: true,
      });
      if (reportedHead && !sameSha(reportedHead, pin.reviewedSha)) {
        throw new ConflictError(
          'The reported head does not match the reviewed attempt; refresh and retry');
      }
      if (merge.headSha && !sameSha(pin.reviewedSha, merge.headSha)) {
        throw new ConflictError(
          'The review head moved after the attempt; run a new review');
      }
    } else if (source === 'reviewer') {
      throw new ValidationError(
        'attemptId is required for an automatic conflict hand-off');
    }
    const pinnedHead = pin ? pin.reviewedSha : head;
    if (!pinnedHead) {
      // The provider has not published a head yet (GitHub computes it
      // asynchronously); a retry is safe because the report is idempotent.
      throw new ConflictError('The review head is not available yet; retry');
    }

    await this.dispatch.assertCanCreate(ticketId, source);

    const result = await this.fixRequests.createOrEnsure(
      ticketId,
      { attemptId, feedback: conflictFeedback(context) },
      {
        actorId,
        allowApproved: true,
        phaseMetadata: {
          conflict: { headSha: pinnedHead, files: sources.length },
        },
      }
    );
    if (result.escalated) {
      return {
        ...context,
        headSha: pinnedHead,
        action: ACTIONS.ESCALATE,
        reason: result.reason || null,
        round: result.round == null ? null : result.round,
      };
    }
    return {
      ...context,
      headSha: pinnedHead,
      action: ACTIONS.FIXER,
      round: pin ? pin.round : null,
      created: result.created === true,
      request: result.request || null,
    };
  }
}

const service = new ConflictHandoffService();
module.exports = service;
module.exports.ConflictHandoffService = ConflictHandoffService;
module.exports.ACTIONS = ACTIONS;
