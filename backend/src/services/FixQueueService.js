const { pool, transaction } = require('../db');
const FixEscalationService = require('./FixEscalationService');
const FixNoProgressService = require('./FixNoProgressService');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  ForbiddenError,
} = require('../errors/HttpError');

/**
 * fg-32b1: fix queue, atomic claim and lease renewal.
 *
 * A claim is a single transaction over the active fix request. Only due
 * `queued` rows are claimable; a live lease owned by another runtime conflicts,
 * while an expired lease is reclaimed and recorded as a `fix.lease_reclaimed`
 * harness event. `renew` only extends a live lease owned by the caller.
 */

const DEFAULT_LEASE_SECONDS = 1800;
const MIN_LEASE_SECONDS = 60;
const MAX_LEASE_SECONDS = 86_400;
const DEFAULT_QUEUE_LIMIT = 20;
const MAX_QUEUE_LIMIT = 100;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_MAX_ATTEMPTS = 10;
const BASE_BACKOFF_SECONDS = 60;
const MAX_BACKOFF_SECONDS = 3600;
const MAX_ERROR_LENGTH = 8192;
const PREVIOUS_VERIFICATION_MAX_ITEMS = 10;
const PREVIOUS_VERIFICATION_MAX_OUTPUT = 2000;
const PREVIOUS_DIFF_MAX_FILES = 20;

function textValue(value) {
  return value == null ? '' : String(value).trim();
}

function isTruthy(value) {
  return value === true || value === 'true' || value === 't' || value === 1;
}

function intValue(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function withPhase(item, phase) {
  if (item == null || typeof item !== 'object' || Array.isArray(item)) {
    return item;
  }
  if (textValue(item.phase)) {
    return item;
  }
  return { ...item, phase };
}

function verificationResults(raw) {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (raw == null || typeof raw !== 'object') {
    return [];
  }
  const results = [];
  // ReviewTicketProcessor keeps installs and commands separate; a writer that
  // stores that shape must not drop an install failure.
  if (Array.isArray(raw.installs)) {
    results.push(...raw.installs.map((item) => withPhase(item, 'install')));
  }
  if (Array.isArray(raw.commands)) {
    results.push(...raw.commands);
  }
  if (Array.isArray(raw.results)) {
    results.push(...raw.results);
  }
  if (Array.isArray(raw.verification)) {
    results.push(...raw.verification);
  } else if (raw.verification != null && typeof raw.verification === 'object') {
    results.push(...verificationResults(raw.verification));
  }
  return results;
}

/**
 * Render the previous review attempt's (or previous fix run's) failed
 * verification commands for the prompt.
 *
 * Events are already redacted for storage; the prompt builder treats the
 * result as untrusted data. Filter the full result set before capping so a
 * late failure is not hidden by earlier passing setup commands.
 */
function formatPreviousVerification(raw) {
  const results = verificationResults(raw);
  const failed = results.filter((item) => {
    if (item == null || typeof item !== 'object') return false;
    if (isTruthy(item.timedOut)) return true;
    if (item.passed === false || item.passed === 'false') return true;
    const exitCode = intValue(item.exitCode);
    return exitCode != null && exitCode !== 0;
  });
  const selected = (failed.length > 0 ? failed : results)
    .slice(0, PREVIOUS_VERIFICATION_MAX_ITEMS);
  return selected.map((item) => {
    const command = textValue(item.command) || 'verification';
    const phase = textValue(item.phase);
    const timedOut = isTruthy(item.timedOut);
    const exitCode = intValue(item.exitCode);
    let label = phase ? `${phase}: ${command}` : command;
    if (timedOut) {
      label += ' (timed out)';
    } else if (exitCode != null) {
      label += ` (exit ${exitCode})`;
    }
    const output = textValue(item.output);
    return output ? `${label}: ${output.slice(0, PREVIOUS_VERIFICATION_MAX_OUTPUT)}` : label;
  });
}

function formatPreviousDiffSummary(raw) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const files = Array.isArray(raw.files)
    ? raw.files.map(textValue).filter(Boolean).slice(0, PREVIOUS_DIFF_MAX_FILES)
    : [];
  const changedFiles = intValue(raw.changedFiles);
  const additions = intValue(raw.additions);
  const deletions = intValue(raw.deletions);
  const parts = [];
  if (changedFiles != null) {
    parts.push(`${changedFiles} file${changedFiles === 1 ? '' : 's'} changed`);
  }
  if (additions != null || deletions != null) {
    parts.push(`+${additions ?? 0}/-${deletions ?? 0}`);
  }
  if (parts.length === 0 && files.length === 0) {
    return null;
  }
  const counts = parts.join(', ');
  return files.length > 0
    ? `${counts}${counts ? ': ' : ''}${files.join(', ')}`
    : counts;
}

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function maxAttemptsValue() {
  const raw = process.env.FIX_MAX_ATTEMPTS;
  const parsed = raw == null || raw === '' ? DEFAULT_MAX_ATTEMPTS : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_MAX_ATTEMPTS) {
    throw new ValidationError(
      `FIX_MAX_ATTEMPTS must be an integer between 1 and ${MAX_MAX_ATTEMPTS}`);
  }
  return parsed;
}

/** min(2^(attempts-1) * 60s, 1h): the first retry waits a minute. */
function backoffSeconds(attempts) {
  return Math.min(
    BASE_BACKOFF_SECONDS * (2 ** Math.max(0, attempts - 1)),
    MAX_BACKOFF_SECONDS
  );
}

function optionalError(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') {
    throw new ValidationError('error must be a string');
  }
  const error = value.trim();
  if (error.length > MAX_ERROR_LENGTH) {
    throw new ValidationError(`error exceeds ${MAX_ERROR_LENGTH} characters`);
  }
  return error || null;
}

function optionalUuid(value, field) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new ValidationError(`${field} must be a UUID`);
  }
  return value;
}

function optionalAttempt(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
    throw new ValidationError('attempt must be a positive integer');
  }
  return parsed;
}

/**
 * The failure reason for the attempt before the current claim. `last_error` is
 * written by the same `fix/fail` transaction, so it is normally authoritative;
 * a failed fix run that finished before this claim covers the lost-response or
 * restart case where the call never committed (fg-32-d20). The current attempt's
 * run finishes after the claim, so it is excluded by the claim timestamp.
 *
 * A run only proves a *lost* attempt when its attempt number is above the
 * recorded `attempts` (the lost call never incremented the count). A run at or
 * below `attempts` was already covered by `last_error`, which can be newer
 * (for example when that attempt's `finishRun` failed but `fix/fail` landed),
 * so the recorded error must win.
 */
async function previousFailureReason(client, ticketId, request) {
  if (request.updated_at == null) {
    return request.last_error ?? null;
  }
  const { rows } = await client.query(
    `SELECT attempt, error
       FROM harness_runs
      WHERE ticket_id = $1
        AND purpose = 'fix'
        AND fix_request_id = $2
        AND status = 'failed'
        AND finished_at IS NOT NULL
        AND finished_at < $3
        AND NULLIF(BTRIM(error), '') IS NOT NULL
      ORDER BY finished_at DESC
      LIMIT 1`,
    [ticketId, request.id, request.updated_at]
  );
  const run = rows[0];
  if (run && Number(run.attempt) > Number(request.attempts || 0)) {
    return run.error || request.last_error || null;
  }
  return request.last_error || (run ? run.error : null);
}

function leaseValue(value) {
  const raw = value == null ? process.env.FIX_LEASE_TTL_SECONDS : value;
  const parsed = raw == null || raw === '' ? DEFAULT_LEASE_SECONDS : Number(raw);
  if (!Number.isInteger(parsed)
      || parsed < MIN_LEASE_SECONDS
      || parsed > MAX_LEASE_SECONDS) {
    throw new ValidationError(
      `lease seconds must be between ${MIN_LEASE_SECONDS} and ${MAX_LEASE_SECONDS}`);
  }
  return parsed;
}

function queueLimit(value) {
  const parsed = value == null ? DEFAULT_QUEUE_LIMIT : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_QUEUE_LIMIT) {
    throw new ValidationError(`limit must be between 1 and ${MAX_QUEUE_LIMIT}`);
  }
  return parsed;
}

class FixQueueService {
  async listQueue(projectId, options = {}) {
    const project = positiveId(projectId, 'projectId');
    const limit = queueLimit(options.limit);
    const { rows } = await pool.query(
      `SELECT fr.*,
              t.title,
              t.description,
              t.status AS ticket_status,
              t.phase AS ticket_phase,
              t.project_id,
              t.pr_url,
              t.review_round,
              t.reviewed_sha AS ticket_reviewed_sha,
              COALESCE((
                SELECT json_agg(json_build_object(
                         'severity', f.severity,
                         'file', f.file,
                         'line', f.line,
                         'message', f.message,
                         'suggestion', f.suggestion
                       ) ORDER BY
                           CASE f.severity
                             WHEN 'critical' THEN 0
                             WHEN 'warning' THEN 1
                             ELSE 2
                           END,
                           f.file NULLS LAST,
                           f.line NULLS LAST,
                           f.finding_key)
                  FROM ticket_review_findings f
                 WHERE f.attempt_id = fr.attempt_id
              ), '[]'::json) AS findings,
              COALESCE((
                SELECT json_agg(rt.requirement_id ORDER BY rt.requirement_id)
                  FROM ticket_requirement_trace rt
                 WHERE rt.ticket_id = fr.ticket_id
                   AND rt.evidence_sha = fr.reviewed_sha
                   AND rt.status IN ('missing', 'partial')
                   -- Mirror RequirementTraceService.activeWaiver: an active
                   -- waiver is already excluded by the gate, so do not ask the
                   -- fixer to address it again.
                   AND NOT (
                     COALESCE(rt.waiver_reason, '') <> ''
                     AND (rt.waiver_expires_at IS NULL OR rt.waiver_expires_at > NOW())
                   )
              ), '[]'::json) AS requirement_ids,
              a.verification AS attempt_verification,
              COALESCE((
                SELECT json_agg(json_build_object(
                         'command', e.payload->>'command',
                         'phase', e.payload->>'phase',
                         'exitCode', e.payload->>'exitCode',
                         'timedOut', e.payload->>'timedOut',
                         'passed', e.payload->>'passed',
                         'output', e.payload->>'output'
                       ) ORDER BY e.event_timestamp, e.event_id)
                  FROM harness_events e
                 WHERE e.run_id = previous_run.id
                   AND e.type = 'verification.result'
              ), '[]'::json) AS previous_fix_verification,
              COALESCE(
                (
                  SELECT e.payload
                    FROM harness_events e
                   WHERE e.run_id = reviewed_run.id
                     AND e.type = 'diff.collected'
                   ORDER BY e.event_timestamp DESC, e.event_id DESC
                   LIMIT 1
                ),
                (
                  SELECT e.payload
                    FROM harness_events e
                   WHERE e.run_id = previous_run.id
                     AND e.type = 'diff.collected'
                   ORDER BY e.event_timestamp DESC, e.event_id DESC
                   LIMIT 1
                )
              ) AS previous_diff_summary
         FROM ticket_fix_requests fr
         JOIN tickets t ON t.id = fr.ticket_id
         LEFT JOIN ticket_review_attempts a ON a.id = fr.attempt_id
         LEFT JOIN LATERAL (
           SELECT r.id
             FROM harness_runs r
            WHERE r.ticket_id = fr.ticket_id
              AND r.head_sha = fr.reviewed_sha
              AND r.status <> 'running'
            ORDER BY r.started_at DESC, r.id DESC
            LIMIT 1
         ) reviewed_run ON TRUE
         LEFT JOIN LATERAL (
           SELECT r.id
             FROM harness_runs r
            WHERE r.ticket_id = fr.ticket_id
              AND r.purpose = 'fix'
              AND r.status <> 'running'
            ORDER BY r.started_at DESC, r.id DESC
            LIMIT 1
         ) previous_run ON TRUE
        WHERE t.project_id = $1
          AND t.deleted_at IS NULL
          AND t.status = 'in_progress'
          AND (
            (fr.state = 'queued'
              AND (fr.next_attempt_at IS NULL OR fr.next_attempt_at <= NOW()))
            OR (fr.state IN ('claimed', 'fixing')
              AND fr.lease_expires_at IS NOT NULL
              AND fr.lease_expires_at <= NOW())
          )
        ORDER BY fr.created_at
        LIMIT $2`,
      [project, limit]
    );
    return rows.map(({
      attempt_verification: attemptVerification,
      previous_fix_verification: fixVerification,
      ...row
    }) => ({
      ...row,
      previous_verification: formatPreviousVerification(
        verificationResults(attemptVerification).length > 0
          ? attemptVerification
          : fixVerification
      ),
      previous_diff_summary: formatPreviousDiffSummary(row.previous_diff_summary),
    }));
  }

  async claim(ticketId, options = {}) {
    const ticket = positiveId(ticketId, 'ticketId');
    const runtime = positiveId(options.runtimeId, 'runtimeId');
    const lease = leaseValue(options.leaseSeconds);
    return transaction((client) =>
      this.claimWithClient(client, ticket, runtime, lease));
  }

  async claimWithClient(client, ticketId, runtimeId, leaseSeconds) {
    const selected = await client.query(
      `SELECT fr.*, t.project_id,
              (fr.lease_expires_at > NOW()) AS lease_live,
              (fr.next_attempt_at IS NULL OR fr.next_attempt_at <= NOW()) AS due
         FROM ticket_fix_requests fr
         JOIN tickets t ON t.id = fr.ticket_id
          AND t.deleted_at IS NULL
          AND t.status = 'in_progress'
        WHERE fr.ticket_id = $1
          AND fr.state IN ('queued', 'claimed', 'fixing')
        FOR UPDATE OF fr`,
      [ticketId]
    );
    const request = selected.rows[0];
    if (!request) {
      throw new NotFoundError('No active fix request for this ticket');
    }

    if (request.state === 'queued') {
      if (!request.due) {
        throw new ConflictError('Fix request is not due yet');
      }
      const claimed = await client.query(
        `UPDATE ticket_fix_requests
            SET state = 'claimed',
                claimed_by = $2,
                lease_expires_at = NOW() + ($3 * INTERVAL '1 second'),
                updated_at = NOW()
          WHERE id = $1
            AND state = 'queued'
            AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
          RETURNING *`,
        [request.id, runtimeId, leaseSeconds]
      );
      if (!claimed.rows[0]) {
        throw new ConflictError('Fix request is no longer claimable');
      }
      await this.markFixing(client, ticketId);
      return { request: claimed.rows[0], claimed: true, reclaimed: false };
    }

    if (request.claimed_by != null && Number(request.claimed_by) === runtimeId
        && request.lease_live === true) {
      return { request, claimed: false, reclaimed: false };
    }
    if (request.lease_live === true) {
      throw new ConflictError('Fix request is claimed by another agent');
    }

    const reclaimed = await client.query(
      `UPDATE ticket_fix_requests
          SET state = 'claimed',
              claimed_by = $2,
              lease_expires_at = NOW() + ($3 * INTERVAL '1 second'),
              updated_at = NOW()
        WHERE id = $1
          AND state IN ('claimed', 'fixing')
        RETURNING *`,
      [request.id, runtimeId, leaseSeconds]
    );
    if (!reclaimed.rows[0]) {
      throw new ConflictError('Fix request is no longer claimable');
    }
    await this.markFixing(client, ticketId);
    await this.auditReclaim(client, request, runtimeId);
    return { request: reclaimed.rows[0], claimed: true, reclaimed: true };
  }

  async renew(ticketId, options = {}) {
    const ticket = positiveId(ticketId, 'ticketId');
    const runtime = positiveId(options.runtimeId, 'runtimeId');
    const lease = leaseValue(options.leaseSeconds);
    return transaction((client) =>
      this.renewWithClient(client, ticket, runtime, lease));
  }

  async renewWithClient(client, ticketId, runtimeId, leaseSeconds) {
    const selected = await client.query(
      `SELECT fr.*, (fr.lease_expires_at > NOW()) AS lease_live
         FROM ticket_fix_requests fr
         JOIN tickets t ON t.id = fr.ticket_id
          AND t.deleted_at IS NULL
          AND t.status = 'in_progress'
        WHERE fr.ticket_id = $1
          AND fr.state IN ('claimed', 'fixing')
        FOR UPDATE OF fr`,
      [ticketId]
    );
    const request = selected.rows[0];
    if (!request) {
      throw new NotFoundError('No claimed fix request for this ticket');
    }
    if (request.claimed_by == null || Number(request.claimed_by) !== runtimeId) {
      throw new ConflictError('Fix lease is not owned by this agent');
    }
    if (request.lease_live !== true) {
      throw new ConflictError('Fix lease has expired; reclaim the request');
    }
    const renewed = await client.query(
      `UPDATE ticket_fix_requests
          SET lease_expires_at = NOW() + ($2 * INTERVAL '1 second'),
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [request.id, leaseSeconds]
    );
    return renewed.rows[0];
  }

  /**
   * Record a failed attempt (fg-32d2b, FR12).
   *
   * Below `FIX_MAX_ATTEMPTS` the request returns to `queued` with exponential
   * backoff and the ticket stays `in_progress` (`changes_requested`); at the
   * limit the request is `failed` and the ticket escalates
   * `in_progress -> review -> human_approval`. The caller must own the live
   * claim. When the caller sends the attempt it started, a stale retry after a
   * same-runtime re-claim is an idempotent no-op instead of consuming the new
   * attempt (fg-32-d17).
   */
  async fail(ticketId, options = {}) {
    const ticket = positiveId(ticketId, 'ticketId');
    const runtime = positiveId(options.runtimeId, 'runtimeId');
    const requestId = optionalUuid(options.requestId, 'requestId');
    const message = optionalError(options.error);
    const attempt = optionalAttempt(options.attempt);
    const maxAttempts = maxAttemptsValue();
    return transaction((client) =>
      this.failWithClient(client, ticket, runtime, {
        requestId, message, maxAttempts, attempt,
      }));
  }

  async failWithClient(
    client,
    ticketId,
    runtimeId,
    { requestId, message, maxAttempts, attempt }
  ) {
    const selected = await client.query(
      requestId
        ? `SELECT fr.*, (fr.lease_expires_at > NOW()) AS lease_live
             FROM ticket_fix_requests fr
            WHERE fr.id = $1 AND fr.ticket_id = $2
            FOR UPDATE OF fr`
        : `SELECT fr.*, (fr.lease_expires_at > NOW()) AS lease_live
             FROM ticket_fix_requests fr
            WHERE fr.ticket_id = $1
              AND fr.state IN ('claimed', 'fixing')
            ORDER BY fr.created_at DESC
            LIMIT 1
            FOR UPDATE OF fr`,
      requestId ? [requestId, ticketId] : [ticketId]
    );
    const request = selected.rows[0];
    if (!request) {
      throw new NotFoundError('No fix request to fail for this ticket');
    }
    const recordedAttempts = Number(request.attempts || 0);
    // Ownership comes first: another runtime's claim (live or expired) must
    // stay a 403 even when the caller sends an attempt it never owned, so the
    // stale no-op below cannot leak another runtime's feedback/last_error.
    if (request.claimed_by != null && Number(request.claimed_by) !== runtimeId) {
      throw new ForbiddenError('Fix request is not owned by this runtime');
    }
    if (attempt != null && attempt !== recordedAttempts + 1) {
      if (attempt > recordedAttempts + 1) {
        // A future attempt is a caller bug, not a lost response. Telling it
        // "already recorded" would leave the claim stuck until the lease
        // expires; a 400 makes the mismatch visible.
        throw new ValidationError('attempt is ahead of the recorded attempts');
      }
      // The attempt this caller started is already recorded (a lost response
      // while queued, or a same-runtime re-claim). Treat the retry as applied
      // instead of consuming the new attempt.
      return {
        request,
        attempts: recordedAttempts,
        requeued: false,
        escalated: false,
        failed: false,
        alreadyRecorded: true,
        reason: 'stale_attempt',
      };
    }
    if (request.claimed_by == null || Number(request.claimed_by) !== runtimeId) {
      throw new ForbiddenError('Fix request is not owned by this runtime');
    }
    if (!['claimed', 'fixing'].includes(request.state)) {
      throw new ConflictError(`Fix request is ${request.state}, not failable`);
    }
    if (request.lease_live !== true) {
      // The database clock decides: an expired claim is reclaimable, so it
      // must not consume an attempt.
      throw new ConflictError('Fix lease has expired; reclaim the request');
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

    const attempts = Number(request.attempts || 0) + 1;
    if (ticket.phase !== 'in_progress' || ticket.status !== 'in_progress') {
      // The ticket left execution while the fix was running. A queued request
      // would never be listed (the queue requires in_progress), so terminate
      // it and leave the ticket to whoever moved it; no phase is touched.
      const failed = await client.query(
        `UPDATE ticket_fix_requests
            SET state = 'failed',
                attempts = $2,
                claimed_by = NULL,
                lease_expires_at = NULL,
                next_attempt_at = NULL,
                last_error = $3,
                updated_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [request.id, attempts, message]
      );
      return {
        request: failed.rows[0],
        attempts,
        requeued: false,
        escalated: false,
        failed: true,
        reason: 'ticket_not_in_progress',
      };
    }
    if (attempts < maxAttempts) {
      // FR10: some failures prove another round cannot help. A moved remote
      // (a human push), an empty diff, or the same verification failure twice
      // escalates now instead of consuming the attempt budget. The previous
      // fingerprint is normally in last_error; if that failure call was lost
      // (a restart between finishRun and fix/fail), the failed run row still
      // carries it, so the comparison survives (fg-32-d20).
      const previousError = await previousFailureReason(client, ticketId, request);
      const noProgress = FixNoProgressService.failureNoProgress({
        error: message,
        previousError,
      });
      if (noProgress) {
        const escalated = await this.escalateTerminal(client, {
          request,
          ticket,
          attempts,
          message,
          reason: 'no_progress',
          extra: { kind: noProgress },
        });
        return {
          request: escalated,
          attempts,
          requeued: false,
          escalated: true,
          noProgress,
        };
      }

      const backoff = backoffSeconds(attempts);
      const updated = await client.query(
        `UPDATE ticket_fix_requests
            SET state = 'queued',
                attempts = $2,
                claimed_by = NULL,
                lease_expires_at = NULL,
                next_attempt_at = NOW() + ($3 * INTERVAL '1 second'),
                last_error = $4,
                updated_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [request.id, attempts, backoff, message]
      );
      await client.query(
        `UPDATE tickets
            SET review_state = 'changes_requested', updated_at = NOW()
          WHERE id = $1`,
        [ticketId]
      );
      return {
        request: updated.rows[0],
        attempts,
        requeued: true,
        escalated: false,
        backoffSeconds: backoff,
      };
    }

    // At the limit: failed, then escalated. Both ticket updates and the phase
    // rows commit with the request update.
    const escalated = await this.escalateTerminal(client, {
      request,
      ticket,
      attempts,
      message,
      reason: 'fix_attempts_exhausted',
    });
    return {
      request: escalated,
      attempts,
      requeued: false,
      escalated: true,
    };
  }

  /**
   * Terminal failure: mark the request failed, let the phase-aware escalation
   * move the ticket to a human, then record the request as escalated.
   */
  async escalateTerminal(client, {
    request,
    ticket,
    attempts,
    message,
    reason,
    extra = null,
  }) {
    const failed = await client.query(
      `UPDATE ticket_fix_requests
          SET state = 'failed',
              attempts = $2,
              claimed_by = NULL,
              lease_expires_at = NULL,
              next_attempt_at = NULL,
              last_error = $3,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [request.id, attempts, message]
    );
    await client.query(
      `UPDATE tickets
          SET review_state = 'fix_failed', updated_at = NOW()
        WHERE id = $1`,
      [ticket.id]
    );
    await FixEscalationService.escalateWithClient(client, ticket, {
      reason,
      requestId: request.id,
      details: {
        attempts,
        ...(message ? { error: message } : {}),
        ...(extra || {}),
      },
      actorType: 'system',
      actorId: 'fix-fail',
    });
    // The escalation service only rewrites an active request; this one was
    // just marked `failed` above, so record the terminal escalation here.
    const escalated = await client.query(
      `UPDATE ticket_fix_requests
          SET state = 'escalated', updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [request.id]
    );
    return escalated.rows[0] || failed.rows[0];
  }

  async markFixing(client, ticketId) {
    await client.query(
      `UPDATE tickets
          SET review_state = 'fixing', updated_at = NOW()
        WHERE id = $1`,
      [ticketId]
    );
  }

  async auditReclaim(client, request, runtimeId) {
    await client.query(
      `INSERT INTO harness_events
         (event_id, trace_id, ticket_id, project_id, runtime_id, type, payload)
       VALUES (gen_random_uuid(), gen_random_uuid(), $1, $2, $3,
               'fix.lease_reclaimed', $4::jsonb)`,
      [
        request.ticket_id,
        request.project_id,
        runtimeId,
        JSON.stringify({
          requestId: request.id,
          previousOwner: request.claimed_by,
          previousLeaseExpiresAt: request.lease_expires_at,
        }),
      ]
    );
  }
}

const service = new FixQueueService();
module.exports = service;
module.exports.FixQueueService = FixQueueService;
module.exports.leaseValue = leaseValue;
