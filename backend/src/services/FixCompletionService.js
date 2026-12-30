const { pool, transaction } = require('../db');
const PhaseService = require('./PhaseService');
const logger = require('../utils/logger');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  ForbiddenError,
} = require('../errors/HttpError');

/**
 * fg-32d2a: a fixer publishes, then hands the ticket back to review.
 *
 * `fix/complete` is the only place that moves a fixed ticket
 * `in_progress -> review`. It runs in one transaction with the fix request
 * update, the ticket cache fields and the phase-history row, and it is
 * idempotent: a retry after a lost response returns the completed request
 * instead of failing or moving the ticket twice.
 *
 * The agent's request id is the idempotency key. The runtime that claims the
 * request is the only one allowed to complete it; a completed request is
 * readable by any retry so the response can be recovered.
 */

const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SUMMARY = 8192;
const DEFAULT_RECOVERY_LIMIT = 20;
const MAX_RECOVERY_LIMIT = 100;
// A run that published and is still finishing has a fresh heartbeat. Wait
// until it is terminal or the heartbeat is stale before completing for it.
// The agent renews its run heartbeat every HARNESS_HEARTBEAT_SECONDS (30s
// default, half the run lease), so 120s is four missed heartbeats — short
// enough for a prompt restart recovery and long enough not to race a live
// worker. This is independent of the 900s orphan-reap window because recovery
// only needs the publish evidence, not the run's terminal state.
const RECOVERY_STALE_SECONDS = 120;

function recoveryLimit(value) {
  const parsed = value == null ? DEFAULT_RECOVERY_LIMIT : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_RECOVERY_LIMIT) {
    throw new ValidationError(
      `limit must be between 1 and ${MAX_RECOVERY_LIMIT}`);
  }
  return parsed;
}

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function headSha(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('headSha is required');
  }
  const sha = value.trim().toLowerCase();
  if (!SHA_RE.test(sha)) {
    throw new ValidationError('headSha must be a 40- or 64-character hexadecimal SHA');
  }
  return sha;
}

function optionalRequestId(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ValidationError('requestId must be a UUID');
  }
  return value;
}

function optionalRunId(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ValidationError('expectedRunId must be a UUID');
  }
  return value;
}

function optionalSummary(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') {
    throw new ValidationError('summary must be a string');
  }
  const summary = value.trim();
  if (summary.length > MAX_SUMMARY) {
    throw new ValidationError(`summary exceeds ${MAX_SUMMARY} characters`);
  }
  return summary || null;
}

class FixCompletionService {
  /**
   * Mark the request complete and hand the ticket back to `review`.
   *
   * @param {number|string} ticketId
   * @param {object} input
   * @param {number|string} input.runtimeId the runtime completing the request
   * @param {string} input.headSha the published commit
   * @param {string} [input.requestId] the claimed request id (idempotency key)
   * @param {string} [input.expectedRunId] recovery guard: the run id whose head
   *   was used; fail if a newer run has become the latest
   * @param {string} [input.summary] optional note for the phase history
   */
  async complete(ticketId, input = {}) {
    const id = positiveId(ticketId, 'ticketId');
    const runtimeId = positiveId(input.runtimeId, 'runtimeId');
    const sha = headSha(input.headSha);
    const requestId = optionalRequestId(input.requestId);
    const expectedRunId = optionalRunId(input.expectedRunId);
    const summary = optionalSummary(input.summary);
    const result = await transaction((client) =>
      this.completeWithClient(client, id, runtimeId, sha, {
        requestId, summary, expectedRunId,
      }));
    // The completion path calls PhaseService.applyTransition directly inside
    // its transaction, so the outer QA hook must run after commit.
    try {
      await require('./QaVerificationService').enqueueForTicket(id);
    } catch (error) {
      logger.debug?.(`QA enqueue skipped for completed fix on ticket ${id}: ${error.message}`);
    }
    return result;
  }

  /**
   * Recover completions lost when a worker restarted after publishing.
   *
   * The latest fix run is the evidence: when it recorded a head and is terminal
   * (or its heartbeat is stale), the request can be completed with that head
   * even though the original worker no longer has the in-memory pending entry.
   * A run whose latest attempt has no head is only an attempt marker and is
   * left alone. The ticket is selected by its phase, not its status: an earlier
   * sweep may already have adopted the run into `review` while leaving the
   * ticket in the `in_progress` phase, and that ticket still needs repair. A
   * legacy `done` row with that phase inconsistency is never reopened.
   */
  async recoverPublished(options = {}) {
    const limit = recoveryLimit(options.limit);
    const { rows } = await pool.query(
      `SELECT fr.id AS request_id,
              fr.ticket_id,
              fr.claimed_by,
              latest.id AS run_id,
              latest.head_sha
         FROM ticket_fix_requests fr
         JOIN tickets t ON t.id = fr.ticket_id
          AND t.deleted_at IS NULL
          AND t.phase = 'in_progress'
          AND t.status <> 'done'
         JOIN LATERAL (
           SELECT id, head_sha, finished_at, heartbeat_at
             FROM harness_runs
            WHERE fix_request_id = fr.id
              AND purpose = 'fix'
            ORDER BY started_at DESC, attempt DESC
            LIMIT 1
         ) latest ON TRUE
        WHERE fr.state IN ('claimed', 'fixing')
          AND fr.claimed_by IS NOT NULL
          AND NULLIF(BTRIM(latest.head_sha), '') IS NOT NULL
          AND (
            latest.finished_at IS NOT NULL
            OR latest.heartbeat_at IS NULL
            OR latest.heartbeat_at < NOW() - make_interval(secs => $2)
          )
        ORDER BY fr.updated_at
        LIMIT $1`,
      [limit, RECOVERY_STALE_SECONDS]
    );

    const summary = { scanned: rows.length, recovered: 0, skipped: [] };
    for (const row of rows) {
      try {
        const result = await this.complete(row.ticket_id, {
          runtimeId: row.claimed_by,
          headSha: String(row.head_sha).trim(),
          requestId: row.request_id,
          expectedRunId: row.run_id,
          summary: 'recovered after restart',
        });
        if (result.alreadyCompleted) {
          summary.skipped.push({
            requestId: row.request_id,
            reason: 'already_completed',
          });
        } else {
          summary.recovered += 1;
        }
      } catch (error) {
        const reason = error.code || error.name || 'recovery_failed';
        summary.skipped.push({
          requestId: row.request_id,
          reason,
          message: error.message,
        });
        // A persistent conflict would otherwise stay at the front of the
        // `updated_at` ordering and starve the limit. Record why and move the
        // row behind fresh candidates; a transient conflict is retried later.
        try {
          await pool.query(
            `UPDATE ticket_fix_requests
                SET last_error = $2,
                    updated_at = NOW()
              WHERE id = $1
                AND state IN ('claimed', 'fixing')`,
            [row.request_id, String(error.message || reason).slice(0, 1000)]
          );
        } catch {
          // The skip is already reported; a failed touch only means the row may
          // be retried first on the next sweep.
        }
      }
    }
    return summary;
  }

  /**
   * Caller-owned transaction path (the route uses `complete`, tests use this
   * to assert the SQL without a pool). The caller locks the rows.
   */
  async completeWithClient(
    client,
    ticketId,
    runtimeId,
    sha,
    { requestId, summary, expectedRunId } = {}
  ) {
    const request = await this.lockRequest(client, ticketId, requestId);

    if (request.state === 'completed') {
      // A retry after a lost response: the ticket already moved. Report the
      // stored head, and refuse a different one instead of pretending the
      // completion it asks for happened.
      const stored = await this.storedHeadSha(client, ticketId);
      if (stored && stored !== sha) {
        throw new ConflictError(
          `Fix request was already completed at ${stored}`);
      }
      return {
        completed: true,
        alreadyCompleted: true,
        request,
        ticketId,
        headSha: stored || sha,
      };
    }
    if (request.claimed_by == null || Number(request.claimed_by) !== runtimeId) {
      throw new ForbiddenError('Fix request is not owned by this runtime');
    }
    if (!['claimed', 'fixing'].includes(request.state)) {
      throw new ConflictError(`Fix request is ${request.state}, not completable`);
    }

    const ticketResult = await client.query(
      `SELECT * FROM tickets
        WHERE id = $1 AND deleted_at IS NULL
        FOR UPDATE`,
      [ticketId]
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) {
      throw new NotFoundError('Ticket not found');
    }
    if (ticket.phase !== 'in_progress') {
      throw new ConflictError(
        `Ticket phase is ${ticket.phase || 'unset'}, expected in_progress`);
    }

    // The harness run records the head it published (fg-33 evidence). The
    // latest run is authoritative even when its head is missing: if
    // recordHarnessPublish failed (the D9 warning path) an older attempt's
    // head must not leak into this completion. A blank head means "no
    // evidence", not "evidence from the previous run".
    const evidence = await client.query(
      `SELECT id, head_sha FROM harness_runs
        WHERE fix_request_id = $1
          AND purpose = 'fix'
        ORDER BY started_at DESC, attempt DESC
        LIMIT 1`,
      [request.id]
    );
    const latestRun = evidence.rows.length > 0 ? evidence.rows[0] : null;
    const latestHead = latestRun == null ? null : latestRun.head_sha;
    const recorded = latestHead == null || String(latestHead).trim() === ''
      ? null
      : String(latestHead).trim().toLowerCase();
    if (expectedRunId
        && (latestRun == null || String(latestRun.id) !== String(expectedRunId))) {
      throw new ConflictError(
        'The latest fix run changed while the completion was being recovered');
    }
    if (expectedRunId && recorded == null) {
      throw new ConflictError(
        'The fix run no longer has a published head to recover');
    }
    if (recorded && recorded !== sha) {
      throw new ConflictError(
        `headSha ${sha} does not match the published fix run head ${recorded}`);
    }

    const updated = await client.query(
      `UPDATE ticket_fix_requests
          SET state = 'completed',
              lease_expires_at = NULL,
              last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [request.id]
    );
    if (updated.rows.length === 0) {
      throw new ConflictError('Fix request is no longer completable');
    }

    await client.query(
      `UPDATE tickets
          SET review_state = 'awaiting_review',
              reviewed_sha = $2,
              updated_at = NOW()
        WHERE id = $1`,
      [ticketId, sha]
    );

    const transition = await PhaseService.applyTransition(client, ticket, 'review', {
      actorType: 'agent',
      actorId: String(runtimeId),
      metadata: {
        reason: 'fix_completed',
        requestId: request.id,
        headSha: sha,
        ...(summary ? { summary } : {}),
      },
    });

    return {
      completed: true,
      alreadyCompleted: false,
      request: updated.rows[0],
      ticketId,
      headSha: sha,
      fromPhase: transition.fromPhase,
      toPhase: transition.toPhase,
      status: transition.status,
    };
  }

  async lockRequest(client, ticketId, requestId) {
    if (requestId) {
      const result = await client.query(
        `SELECT * FROM ticket_fix_requests
          WHERE id = $1 AND ticket_id = $2
          FOR UPDATE`,
        [requestId, ticketId]
      );
      if (result.rows.length === 0) {
        throw new NotFoundError('Fix request not found for this ticket');
      }
      return result.rows[0];
    }
    // Only an active request can be completed without an id. Idempotent
    // retries always send the id, so a completed row must never be picked
    // here while an active one exists.
    const result = await client.query(
      `SELECT * FROM ticket_fix_requests
        WHERE ticket_id = $1
          AND state IN ('claimed', 'fixing')
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE`,
      [ticketId]
    );
    if (result.rows.length === 0) {
      throw new NotFoundError('No fix request to complete for this ticket');
    }
    return result.rows[0];
  }

  async storedHeadSha(client, ticketId) {
    const result = await client.query(
      `SELECT reviewed_sha FROM tickets
        WHERE id = $1 AND deleted_at IS NULL`,
      [ticketId]
    );
    if (result.rows.length === 0) {
      throw new NotFoundError('Ticket not found');
    }
    const value = result.rows[0].reviewed_sha;
    return typeof value === 'string' && value.trim() !== ''
      ? value.trim().toLowerCase()
      : null;
  }
}

const service = new FixCompletionService();
module.exports = service;
module.exports.FixCompletionService = FixCompletionService;
