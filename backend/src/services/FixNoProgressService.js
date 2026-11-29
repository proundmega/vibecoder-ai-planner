const REMOTE_HEAD_MOVED = /remote_head_moved/i;
const NO_CHANGES = /nothing to publish|no new commit|no_progress/i;
const VERIFICATION = /verification failed/i;

/**
 * fg-32d1b (FR10): detect that another fix round would not make progress.
 *
 * The rule is enforced at the two places that would otherwise spend a round:
 *
 * - `request_changes` compares the latest completed fix request with the new
 *   review attempt: a re-review at the fixer's base SHA means no new commit,
 *   and an identical non-empty critical `finding_key` set means the fixer did
 *   not address the findings;
 * - `fix/fail` compares the failure reason with the previous attempt: a
 *   `remote_head_moved` publish or an empty diff escalates immediately, and a
 *   verification failure with the same command/exit/digest twice escalates
 *   instead of consuming the attempt budget.
 *
 * Escalation itself stays in `FixEscalationService`; this service only
 * classifies and returns the reason/detail for the caller.
 */

function normalize(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

class FixNoProgressService {
  /**
   * Classify a `fix/fail` reason.
   *
   * @param {object} input
   * @param {string} [input.error] the current failure reason
   * @param {string} [input.previousError] the request's stored last error
   * @returns {string|null} `remote_head_moved`, `no_new_commit`,
   *   `verification_unchanged`, or null when the retry is normal
   */
  failureNoProgress({ error, previousError } = {}) {
    const reason = normalize(error);
    if (!reason) return null;
    // Verification is classified first: its fingerprinted command/output can
    // contain "remote_head_moved" or "nothing to publish" as test data and
    // must not be mistaken for a publish outcome.
    if (VERIFICATION.test(reason)) {
      const previous = normalize(previousError);
      return previous && previous === reason ? 'verification_unchanged' : null;
    }
    if (REMOTE_HEAD_MOVED.test(reason)) return 'remote_head_moved';
    if (NO_CHANGES.test(reason)) return 'no_new_commit';
    return null;
  }

  /**
   * Check a reviewer request against the latest completed fix request.
   *
   * @param {object} db a pool or transaction client
   * @param {number|string} ticketId
   * @param {object} attempt `{ id, reviewedSha }` for the new attempt
   * @returns {Promise<object|null>} `{ detail, previousRequestId }` or null
   */
  async reviewerNoProgress(db, ticketId, attempt) {
    if (!attempt || !attempt.id) return null;

    const previousResult = await db.query(
      `SELECT id, attempt_id, reviewed_sha
         FROM ticket_fix_requests
        WHERE ticket_id = $1 AND state = 'completed'
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1`,
      [ticketId]
    );
    const previous = previousResult.rows[0];
    if (!previous) return null;

    const attemptSha = normalize(attempt.reviewedSha);
    const previousSha = normalize(previous.reviewed_sha);
    if (attemptSha && previousSha && attemptSha === previousSha) {
      // The re-review is still at the base the fixer started from: the fixer
      // produced no new commit.
      return { detail: 'no_new_commit', previousRequestId: previous.id };
    }

    if (!previous.attempt_id) return null;
    const findings = await db.query(
      `SELECT attempt_id, finding_key
         FROM ticket_review_findings
        WHERE attempt_id = ANY($1::uuid[])
          AND severity = 'critical'`,
      [[previous.attempt_id, attempt.id]]
    );
    const previousKeys = new Set();
    const currentKeys = new Set();
    for (const row of findings.rows) {
      if (String(row.attempt_id) === String(attempt.id)) {
        currentKeys.add(row.finding_key);
      } else {
        previousKeys.add(row.finding_key);
      }
    }
    if (currentKeys.size === 0 || previousKeys.size !== currentKeys.size) {
      return null;
    }
    for (const key of currentKeys) {
      if (!previousKeys.has(key)) return null;
    }
    return {
      detail: 'repeated_critical_findings',
      previousRequestId: previous.id,
    };
  }
}

const service = new FixNoProgressService();
module.exports = service;
module.exports.FixNoProgressService = FixNoProgressService;
