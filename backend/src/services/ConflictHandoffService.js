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
 * becomes a fix request through the existing fg-32 path, so the round cap,
 * dispatch mode, lease, escalation and no-progress rules all apply unchanged.
 * The report is pinned to the head the agent merged; a moved head is a retry.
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

function conflictFeedback(sources, headSha) {
  const header = `The review branch conflicts with the base branch`
    + `${headSha ? ` at ${headSha}` : ''}.\n`
    + 'Merge the base and resolve these files, keeping the reviewed change:\n';
  const lines = sources.map((path) => `- ${path}`).join('\n');
  const text = `${header}${lines}`;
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
   * (repo-relative conflicting paths) and {@code provider}.
   */
  async report(projectId, ticketId, {
    headSha = null,
    files = [],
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
    const head = reportedHead || merge.headSha || null;
    const { state, lockfiles, sources } = ConflictClassifier.classify(files);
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
    if (!head) {
      // The provider has not published a head yet (GitHub computes it
      // asynchronously); a retry is safe because the report is idempotent.
      throw new ConflictError('The review head is not available yet; retry');
    }

    // The hand-off is automatic dispatch, so FIX_LOOP_MODE=off|manual refuses
    // it exactly like a reviewer's request_changes (fg-32c2b).
    await this.dispatch.assertCanCreate(ticketId, 'reviewer');

    const result = await this.fixRequests.createOrEnsure(
      ticketId,
      { feedback: conflictFeedback(sources, head) },
      {
        actorId,
        phaseMetadata: {
          conflict: { headSha: head, files: sources.length },
        },
      }
    );
    if (result.escalated) {
      return {
        ...context,
        action: ACTIONS.ESCALATE,
        reason: result.reason || null,
        round: result.round == null ? null : result.round,
      };
    }
    return {
      ...context,
      action: ACTIONS.FIXER,
      created: result.created === true,
      request: result.request || null,
    };
  }
}

const service = new ConflictHandoffService();
module.exports = service;
module.exports.ConflictHandoffService = ConflictHandoffService;
module.exports.ACTIONS = ACTIONS;
