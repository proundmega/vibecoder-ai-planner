const crypto = require('crypto');
const { pool } = require('../db');
const logger = require('../utils/logger');
const { redactText, redactPayload } = require('../utils/harnessRedaction');
const {
  redactText: redactProfileText,
  redactResult: redactProfileResult,
} = require('../utils/repoProfileRedaction');
const {
  ValidationError, NotFoundError, ForbiddenError, ConflictError,
} = require('../errors/HttpError');
const {
  QA_POLICY_DEFAULTS,
  RETRY_BACKOFF_CAP_SECONDS,
  normalizeQaPolicy,
  isRetryableQaErrorCode,
} = require('../utils/qaSignals');

/**
 * fg-159: behavioral QA verification jobs.
 *
 * One row per (ticket, head SHA). Jobs are queued when an enabled profile's
 * ticket enters review, claimed by reviewer runtimes under a lease, and
 * completed with a bounded, redacted report. Stale SHAs are cancelled; a
 * newer head SHA supersedes queued/claimed work. QA never approves or merges.
 */

const VERDICTS = Object.freeze(['pass', 'fail', 'partial', 'error']);
const DEFAULT_LEASE_SECONDS = 900;
const MIN_LEASE_SECONDS = 30;
const MAX_LEASE_SECONDS = 86400;
const MAX_ATTEMPTS = 3;
const MAX_SUMMARY_CHARS = 4000;
const MAX_EVIDENCE_BYTES = 64 * 1024;
const MAX_ERROR_CODE_CHARS = 64;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function uuid(value, field) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ValidationError(`${field} must be a UUID`);
  }
  return value;
}

function normalizeSha(value, field = 'headSha') {
  if (typeof value !== 'string' || !SHA_RE.test(value.trim())) {
    throw new ValidationError(
      `${field} must be a 40- or 64-character hexadecimal SHA`);
  }
  return value.trim().toLowerCase();
}

function optionalSha(value, field = 'headSha') {
  if (value === undefined || value === null || value === '') return null;
  return normalizeSha(value, field);
}

function normalizeVerdict(value) {
  const verdict = value == null ? '' : String(value).trim().toLowerCase();
  if (!VERDICTS.includes(verdict)) {
    throw new ValidationError(`verdict must be one of: ${VERDICTS.join(', ')}`);
  }
  return verdict;
}

function clampLease(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_LEASE_SECONDS;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_LEASE_SECONDS;
  return Math.max(MIN_LEASE_SECONDS, Math.min(MAX_LEASE_SECONDS, Math.trunc(parsed)));
}

function cleanSummary(value, required = true) {
  if (value === undefined || value === null || value === '') {
    if (!required) return null;
    throw new ValidationError('summary is required');
  }
  if (typeof value !== 'string') throw new ValidationError('summary must be a string');
  const text = redactProfileText(redactText(value.trim()));
  if (!text) {
    if (!required) return null;
    throw new ValidationError('summary must not be blank');
  }
  return text.length > MAX_SUMMARY_CHARS
    ? `${text.slice(0, MAX_SUMMARY_CHARS)}…`
    : text;
}

function cleanErrorCode(value) {
  if (value === undefined || value === null || value === '') return 'qa_failed';
  const code = String(value).trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(code) || code.length > MAX_ERROR_CODE_CHARS) {
    throw new ValidationError('errorCode is invalid');
  }
  return code;
}

function cleanEvidence(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('evidence must be a JSON object');
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_EVIDENCE_BYTES) {
    throw new ValidationError('evidence must be at most 64 KiB');
  }
  const safe = redactPayload(redactProfileResult(value)).payload;
  const serialized = JSON.stringify(safe);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_EVIDENCE_BYTES) {
    throw new ValidationError('evidence must be at most 64 KiB');
  }
  return safe;
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    prUrl: row.pr_url || null,
    baseRef: row.base_ref || null,
    headRef: row.head_ref || null,
    headSha: row.head_sha,
    profileId: row.profile_id || null,
    status: row.status,
    verdict: row.verdict || null,
    summary: row.summary || null,
    evidence: row.evidence || {},
    claimedByRuntime: row.claimed_by_runtime == null
      ? null
      : Number(row.claimed_by_runtime),
    leaseExpiresAt: row.lease_expires_at || null,
    attempts: Number(row.attempts || 0),
    retryCount: Number(row.retry_count || 0),
    failureStreak: Number(row.failure_streak || 0),
    nextAttemptAt: row.next_attempt_at || null,
    lastFailureKind: row.last_failure_kind || null,
    errorCode: row.error_code || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    completedAt: row.completed_at || null,
  };
}

function mapQuarantineRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    headSha: row.head_sha,
    reason: row.reason || null,
    consecutiveFailures: Number(row.consecutive_failures || 0),
    quarantinedAt: row.quarantined_at || null,
    expiresAt: row.expires_at || null,
    releasedAt: row.released_at || null,
    releaseReason: row.release_reason || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function enabledQaProfile(row) {
  const qa = row && row.profile && row.profile.qa;
  return Boolean(qa && qa.enabled === true);
}

/**
 * Resolve or create the completed review-attempt identity for a QA-driven fix
 * handoff. Reusing a same-head reviewer attempt (e.g. the primary approval
 * that could not cross the required-QA gate) keeps round/no-progress
 * accounting on the normal reviewer path. If the QA failure wins the race
 * before any reviewer attempt exists, record a QA-origin request_changes
 * attempt for this SHA; the ticket moves to in_progress immediately so the
 * reviewer cannot later complete a second primary attempt on the same SHA.
 */
async function ensureQaFixAttempt(db, row) {
  const existing = await db.query(
    `SELECT id
       FROM ticket_review_attempts
      WHERE ticket_id = $1
        AND lower(reviewed_sha) = lower($2)
        AND status = 'completed'
      ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
      LIMIT 1`,
    [row.ticket_id, row.head_sha]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const inserted = await db.query(
    `INSERT INTO ticket_review_attempts
       (ticket_id, reviewed_sha, status, round, verdict, provider, model,
        reviewer_runtime_id, reviewer_kind, completed_at, verification)
     SELECT t.id, $2, 'completed', GREATEST(COALESCE(t.review_round, 0), 0),
            'request_changes', 'qa', 'behavioral-qa', $3, 'agent', NOW(),
            jsonb_build_object('source', 'qa', 'qaVerificationId', $4::text)
       FROM tickets t
      WHERE t.id = $1
     ON CONFLICT (ticket_id, reviewed_sha, review_pass)
       WHERE status = 'completed' DO NOTHING
     RETURNING id`,
    [row.ticket_id, row.head_sha, row.claimed_by_runtime, row.id]
  );
  if (inserted.rows[0]) return inserted.rows[0].id;

  const raced = await db.query(
    `SELECT id
       FROM ticket_review_attempts
      WHERE ticket_id = $1
        AND lower(reviewed_sha) = lower($2)
        AND status = 'completed'
      ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
      LIMIT 1`,
    [row.ticket_id, row.head_sha]
  );
  return raced.rows[0] ? raced.rows[0].id : null;
}

async function defaultFixHandoff(row, summary, db = pool) {
  const FixDispatchService = require('./FixDispatchService');
  const FixRequestService = require('./FixRequestService');
  try {
    await FixDispatchService.assertCanCreate(row.ticket_id, 'reviewer');
    const feedback = `Behavioral QA ${String(row.verdict || 'fail').toUpperCase()}: ${summary}`
      .slice(0, 8000);
    const attemptId = await ensureQaFixAttempt(db, row);
    if (!attemptId) {
      throw new Error('Could not resolve a completed review attempt for QA');
    }
    await FixRequestService.createOrEnsure(
      row.ticket_id,
      { attemptId, feedback },
      {
        actorId: row.claimed_by_runtime,
        allowAnyVerdict: true,
        phaseSource: 'qa',
        phaseMetadata: {
          feedback,
          qaVerificationId: row.id,
          source: 'qa',
        },
      }
    );
  } catch (error) {
    // Off/manual fix loops or an already active request are expected; the QA
    // result remains durable and the existing fix flow stays authoritative.
    if (error && error.statusCode !== 409) {
      logger.warn(`QA fix handoff skipped for ticket ${row.ticket_id}: ${error.message}`);
    }
  }
}

class QaVerificationService {
  constructor(options = {}) {
    this.db = options.db || { pool };
    this.log = options.log || logger;
    this.events = options.events || null;
    this.fixHandoff = options.fixHandoff
      || ((row, summary) => defaultFixHandoff(
        row, summary, this.db.pool || this.db));
  }

  async _emitFor(type, projectId, ticketId, payload = {}) {
    const event = {
      eventId: crypto.randomUUID(),
      traceId: crypto.randomUUID(),
      projectId,
      ticketId,
      type,
      payload,
    };
    try {
      if (this.events && typeof this.events.emit === 'function') {
        await this.events.emit(event);
      } else if (!this.events) {
        const HarnessEventService = require('./HarnessEventService');
        await HarnessEventService.emit(event);
      }
    } catch (error) {
      this.log.warn(`Could not record QA event ${type}: ${error.message}`);
    }
  }

  async _emit(type, row, payload = {}) {
    return this._emitFor(type, row.project_id, row.ticket_id, {
      qaId: row.id,
      headSha: row.head_sha,
      ...payload,
    });
  }

  /**
   * fg-170 D3: release active quarantines whose TTL elapsed and reset the
   * per-head failure streak so the next rerun starts clean. Called
   * opportunistically from the claim/rerun paths and safe to call directly.
   */
  async releaseExpiredQuarantines(options = {}) {
    const clauses = ['released_at IS NULL', 'expires_at <= NOW()'];
    const params = [];
    if (options.projectId !== undefined && options.projectId !== null) {
      params.push(positiveId(options.projectId, 'projectId'));
      clauses.push(`project_id = $${params.length}`);
    }
    if (options.ticketId !== undefined && options.ticketId !== null) {
      params.push(positiveId(options.ticketId, 'ticketId'));
      clauses.push(`ticket_id = $${params.length}`);
    }
    if (options.headSha !== undefined && options.headSha !== null) {
      params.push(normalizeSha(options.headSha));
      clauses.push(`head_sha = $${params.length}`);
    }
    const released = await this.db.pool.query(
      `UPDATE qa_quarantines
          SET released_at = NOW(), release_reason = 'expired', updated_at = NOW()
        WHERE ${clauses.join(' AND ')}
        RETURNING *`,
      params
    );
    for (const row of released.rows || []) {
      await this._emitFor('qa.quarantine_released', row.project_id, row.ticket_id, {
        quarantineId: row.id,
        headSha: row.head_sha,
        releaseReason: 'expired',
      });
      if (options.resetStreak !== false) {
        await this.db.pool.query(
          `UPDATE qa_verifications
              SET failure_streak = 0, updated_at = NOW()
            WHERE ticket_id = $1 AND head_sha = $2 AND failure_streak > 0`,
          [row.ticket_id, row.head_sha]
        );
      }
    }
    return (released.rows || []).map(mapQuarantineRow);
  }

  async _resolveQaPolicyForQa(qaId) {
    const result = await this.db.pool.query(
      `SELECT p.profile
         FROM qa_verifications j
         JOIN repo_profiles p
           ON p.project_id = j.project_id AND p.status = 'active'
        WHERE j.id = $1
        ORDER BY p.version DESC
        LIMIT 1`,
      [qaId]
    );
    const row = result.rows && result.rows[0];
    return normalizeQaPolicy(row && row.profile && row.profile.qa);
  }

  async _ensureQuarantine(row, failureKind, policy) {
    const ttl = Math.max(1, Math.min(10080,
      Number(policy.quarantine_ttl_minutes || QA_POLICY_DEFAULTS.quarantine_ttl_minutes)));
    try {
      const result = await this.db.pool.query(
        `INSERT INTO qa_quarantines
           (project_id, ticket_id, head_sha, reason, consecutive_failures, expires_at)
         VALUES ($1, $2, $3, $4, $5, NOW() + ($6 * INTERVAL '1 minute'))
         ON CONFLICT (ticket_id, head_sha) DO UPDATE
           SET reason = EXCLUDED.reason,
               consecutive_failures = EXCLUDED.consecutive_failures,
               quarantined_at = NOW(),
               expires_at = EXCLUDED.expires_at,
               released_at = NULL,
               release_reason = NULL,
               updated_at = NOW()
         RETURNING *`,
        [row.project_id, row.ticket_id, row.head_sha, failureKind,
          Number(row.failure_streak || 0), ttl]
      );
      return result.rows && result.rows[0] ? result.rows[0] : null;
    } catch (error) {
      this.log.warn(
        `Could not persist QA quarantine for ticket ${row.ticket_id}: ${error.message}`);
      return null;
    }
  }

  async _afterRetryableFailure(row, failureKind, policy) {
    if (row.status === 'queued') {
      await this._emit('qa.retry_scheduled', row, {
        failureKind,
        verdict: 'error',
        retryCount: Number(row.retry_count || 0),
        nextAttemptAt: row.next_attempt_at || null,
      });
      return;
    }
    if (row.status === 'failed' && row.error_code === 'quarantined') {
      const quarantine = await this._ensureQuarantine(row, failureKind, policy);
      await this._emit('qa.quarantined', row, {
        failureKind,
        quarantineId: quarantine ? quarantine.id : null,
        consecutiveFailures: Number(row.failure_streak || 0),
        expiresAt: quarantine ? quarantine.expires_at : null,
      });
      await this._emit('qa.failed', row, { errorCode: 'quarantined', quarantined: true });
      return;
    }
    if (row.status === 'failed' && row.error_code === 'retry_exhausted') {
      await this._emit('qa.failed', row, {
        errorCode: 'retry_exhausted',
        retriesExhausted: true,
      });
      return;
    }
    if (row.status === 'completed') {
      await this._emit('qa.completed', row, { verdict: row.verdict || 'error' });
      return;
    }
    await this._emit('qa.failed', row, { errorCode: row.error_code || 'qa_failed' });
  }

  async findActiveQaProfile(projectId, db = this.db.pool) {
    const result = await db.query(
      `SELECT id, version, profile
         FROM repo_profiles
        WHERE project_id = $1 AND status = 'active'
        ORDER BY version DESC
        LIMIT 1`,
      [projectId]
    );
    const row = result.rows[0];
    if (!row || !enabledQaProfile(row)) return null;
    return row;
  }

  async resolveHeadSha(ticketId, options = {}, db = this.db.pool) {
    const explicit = optionalSha(options.headSha);
    if (explicit) return { headSha: explicit, prUrl: options.prUrl || null };
    const run = await db.query(
      `SELECT head_sha, pr_url, branch
         FROM harness_runs
        WHERE ticket_id = $1
          AND NULLIF(BTRIM(head_sha), '') IS NOT NULL
        ORDER BY started_at DESC, id DESC
        LIMIT 1`,
      [ticketId]
    );
    if (run.rows[0]) {
      return {
        headSha: normalizeSha(run.rows[0].head_sha),
        prUrl: options.prUrl || run.rows[0].pr_url || null,
        headRef: options.headRef || run.rows[0].branch || null,
      };
    }
    const attempt = await db.query(
      `SELECT a.reviewed_sha, t.branch_name
         FROM ticket_review_attempts a
         JOIN tickets t ON t.id = a.ticket_id
        WHERE a.ticket_id = $1
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 1`,
      [ticketId]
    );
    if (attempt.rows[0]) {
      return {
        headSha: normalizeSha(attempt.rows[0].reviewed_sha),
        prUrl: options.prUrl || null,
        headRef: options.headRef || attempt.rows[0].branch_name || null,
      };
    }
    const qa = await db.query(
      `SELECT head_sha, pr_url, head_ref
         FROM qa_verifications
        WHERE ticket_id = $1
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1`,
      [ticketId]
    );
    if (qa.rows[0]) {
      return {
        headSha: normalizeSha(qa.rows[0].head_sha),
        prUrl: options.prUrl || qa.rows[0].pr_url || null,
        headRef: options.headRef || qa.rows[0].head_ref || null,
      };
    }
    return null;
  }

  async _supersedeOtherShas(ticketId, headSha, db = this.db.pool) {
    const cancelled = await db.query(
      `UPDATE qa_verifications
          SET status = 'cancelled',
              error_code = COALESCE(error_code, 'superseded'),
              completed_at = COALESCE(completed_at, NOW()),
              lease_expires_at = NULL,
              updated_at = NOW()
        WHERE ticket_id = $1
          AND head_sha <> $2
          AND status IN ('queued', 'claimed')
        RETURNING *`,
      [ticketId, headSha]
    );
    for (const row of cancelled.rows) {
      await this._emit('qa.cancelled', row, { reason: 'superseded' });
    }
    return cancelled.rows;
  }

  /**
   * Queue (idempotently) one QA verification for the ticket's current review
   * head. Returns null when the profile is absent/disabled or has no head SHA.
   */
  async enqueueForTicket(ticketId, options = {}) {
    const id = positiveId(ticketId, 'ticketId');
    const ticketResult = await this.db.pool.query(
      `SELECT id, project_id, status, pr_url, deleted_at, archived_at
         FROM tickets
        WHERE id = $1`,
      [id]
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) throw new NotFoundError('Ticket not found');
    if (ticket.deleted_at || ticket.archived_at) return null;
    if (!options.allowNonReview && ticket.status !== 'review') return null;
    const profile = await this.findActiveQaProfile(ticket.project_id);
    if (!profile) return null;
    const resolved = await this.resolveHeadSha(id, options);
    if (!resolved || !resolved.headSha) return null;
    const prUrl = options.prUrl || ticket.pr_url || resolved.prUrl || null;
    const baseRef = options.baseRef
      || (profile.profile && profile.profile.base_branch)
      || null;
    const headRef = options.headRef || resolved.headRef || null;

    await this._supersedeOtherShas(id, resolved.headSha);
    const inserted = await this.db.pool.query(
      `INSERT INTO qa_verifications
         (project_id, ticket_id, pr_url, base_ref, head_ref, head_sha, profile_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')
       ON CONFLICT (ticket_id, head_sha) DO NOTHING
       RETURNING *`,
      [ticket.project_id, id, prUrl, baseRef, headRef, resolved.headSha, profile.id]
    );
    if (inserted.rows[0]) {
      await this._emit('qa.enqueued', inserted.rows[0], { profileId: profile.id });
      return mapRow(inserted.rows[0]);
    }
    const existing = await this.db.pool.query(
      `SELECT * FROM qa_verifications
        WHERE ticket_id = $1 AND head_sha = $2`,
      [id, resolved.headSha]
    );
    return mapRow(existing.rows[0]);
  }

  async cancelForTicket(ticketId, reason = 'cancelled') {
    const id = positiveId(ticketId, 'ticketId');
    const code = cleanErrorCode(reason || 'cancelled');
    const result = await this.db.pool.query(
      `UPDATE qa_verifications
          SET status = 'cancelled',
              error_code = $2,
              completed_at = COALESCE(completed_at, NOW()),
              lease_expires_at = NULL,
              updated_at = NOW()
        WHERE ticket_id = $1 AND status IN ('queued', 'claimed')
        RETURNING *`,
      [id, code]
    );
    for (const row of result.rows) {
      await this._emit('qa.cancelled', row, { reason: code });
    }
    return result.rows.map(mapRow);
  }

  async getLatestForTicket(ticketId) {
    const id = positiveId(ticketId, 'ticketId');
    const result = await this.db.pool.query(
      `SELECT * FROM qa_verifications
        WHERE ticket_id = $1
        ORDER BY updated_at DESC, created_at DESC, id DESC
        LIMIT 1`,
      [id]
    );
    return mapRow(result.rows[0]);
  }

  async rerun(ticketId, _user = null) {
    const id = positiveId(ticketId, 'ticketId');
    await this.releaseExpiredQuarantines({ ticketId: id });
    const ticketResult = await this.db.pool.query(
      'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL',
      [id]
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) throw new NotFoundError('Ticket not found');
    if (ticket.status !== 'review') {
      throw new ConflictError('QA can only be rerun for a ticket in review');
    }
    if (!ticket.pr_url) {
      throw new ConflictError('Ticket has no linked pull request for QA');
    }
    const profile = await this.findActiveQaProfile(ticket.project_id);
    if (!profile) {
      throw new ConflictError('Behavioral QA is not enabled for this project');
    }
    const resolved = await this.resolveHeadSha(id, { prUrl: ticket.pr_url });
    if (!resolved || !resolved.headSha) {
      throw new ConflictError('No PR head SHA is available for QA');
    }
    const headSha = resolved.headSha;
    const prUrl = resolved.prUrl || ticket.pr_url || null;
    const baseRef = (profile.profile && profile.profile.base_branch) || null;
    const headRef = resolved.headRef || ticket.branch_name || null;
    const quarantined = await this.db.pool.query(
      `SELECT q.id, q.expires_at
         FROM qa_quarantines q
        WHERE q.ticket_id = $1
          AND q.head_sha = $2
          AND q.released_at IS NULL
          AND q.expires_at > NOW()
        LIMIT 1`,
      [id, headSha]
    );
    if (quarantined.rows && quarantined.rows[0]) {
      throw new ConflictError(
        'QA is quarantined for this head SHA until the quarantine expires');
    }
    const active = await this.db.pool.query(
      `SELECT status
         FROM qa_verifications
        WHERE ticket_id = $1 AND head_sha = $2`,
      [id, headSha]
    );
    if (active.rows[0] && ['queued', 'claimed'].includes(active.rows[0].status)) {
      throw new ConflictError(
        'QA verification is already queued or claimed for this head SHA');
    }
    await this._supersedeOtherShas(id, headSha);
    const updated = await this.db.pool.query(
      `INSERT INTO qa_verifications
         (project_id, ticket_id, pr_url, base_ref, head_ref, head_sha, profile_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')
       ON CONFLICT (ticket_id, head_sha) DO UPDATE
         SET pr_url = EXCLUDED.pr_url,
             base_ref = EXCLUDED.base_ref,
             head_ref = EXCLUDED.head_ref,
             profile_id = EXCLUDED.profile_id,
             status = 'queued',
             verdict = NULL,
             summary = NULL,
             evidence = '{}'::jsonb,
             claimed_by_runtime = NULL,
             lease_expires_at = NULL,
             attempts = 0,
             retry_count = 0,
             next_attempt_at = NULL,
             last_failure_kind = NULL,
             error_code = NULL,
             completed_at = NULL,
             updated_at = NOW()
       WHERE qa_verifications.ticket_id = $2
         AND qa_verifications.head_sha = $6
         AND qa_verifications.status IN ('completed', 'failed', 'cancelled')
       RETURNING *`,
      [ticket.project_id, id, prUrl, baseRef, headRef, headSha, profile.id]
    );
    if (updated.rows[0]) {
      await this._emit('qa.enqueued', updated.rows[0], { rerun: true });
      return mapRow(updated.rows[0]);
    }
    const existing = await this.db.pool.query(
      `SELECT *
         FROM qa_verifications
        WHERE ticket_id = $1 AND head_sha = $2`,
      [id, headSha]
    );
    if (existing.rows[0]) {
      if (['queued', 'claimed'].includes(existing.rows[0].status)) {
        throw new ConflictError(
          'QA verification is already queued or claimed for this head SHA');
      }
      return mapRow(existing.rows[0]);
    }
    return this.getLatestForTicket(id);
  }

  async claimNext(projectId, runtimeId, leaseSeconds = DEFAULT_LEASE_SECONDS) {
    const project = positiveId(projectId, 'projectId');
    const runtime = positiveId(runtimeId, 'runtimeId');
    const lease = clampLease(leaseSeconds);

    await this.releaseExpiredQuarantines({ projectId: project });

    const expired = await this.db.pool.query(
      `UPDATE qa_verifications
          SET status = 'failed',
              verdict = 'error',
              error_code = 'lease_expired',
              summary = COALESCE(summary, 'QA lease expired before completion'),
              lease_expires_at = NULL,
              completed_at = NOW(),
              updated_at = NOW()
        WHERE project_id = $1
          AND status = 'claimed'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at < NOW()
          AND attempts >= $2
        RETURNING *`,
      [project, MAX_ATTEMPTS]
    );
    for (const row of expired.rows) {
      await this._emit('qa.failed', row, { errorCode: 'lease_expired' });
    }

    const claimed = await this.db.pool.query(
      `WITH candidate AS (
         SELECT j.id
           FROM qa_verifications j
           JOIN tickets t ON t.id = j.ticket_id
          WHERE j.project_id = $1
            AND t.status = 'review'
            AND t.deleted_at IS NULL
            AND t.archived_at IS NULL
            AND j.attempts < $4
            AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= NOW())
            AND NOT EXISTS (
              SELECT 1
                FROM qa_quarantines q
               WHERE q.ticket_id = j.ticket_id
                 AND q.head_sha = j.head_sha
                 AND q.released_at IS NULL
                 AND q.expires_at > NOW()
            )
            AND (
              j.status = 'queued'
              OR (j.status = 'claimed'
                  AND j.lease_expires_at IS NOT NULL
                  AND j.lease_expires_at < NOW())
            )
          ORDER BY j.created_at ASC
          LIMIT 1
          FOR UPDATE OF j SKIP LOCKED
       )
       UPDATE qa_verifications q
          SET status = 'claimed',
              claimed_by_runtime = $2,
              lease_expires_at = NOW() + ($3 * INTERVAL '1 second'),
              attempts = q.attempts + 1,
              error_code = NULL,
              updated_at = NOW()
         FROM candidate
        WHERE q.id = candidate.id
        RETURNING q.*`,
      [project, runtime, lease, MAX_ATTEMPTS]
    );
    if (!claimed.rows[0]) return null;
    await this._emit('qa.claimed', claimed.rows[0], {
      runtimeId: runtime,
      attempt: Number(claimed.rows[0].attempts || 0),
    });
    return mapRow(claimed.rows[0]);
  }

  async heartbeat(qaId, runtimeId, leaseSeconds) {
    const id = uuid(qaId, 'qaId');
    const runtime = positiveId(runtimeId, 'runtimeId');
    const lease = clampLease(leaseSeconds);
    const updated = await this.db.pool.query(
      `UPDATE qa_verifications
          SET lease_expires_at = NOW() + ($3 * INTERVAL '1 second'),
              updated_at = NOW()
        WHERE id = $1
          AND claimed_by_runtime = $2
          AND status = 'claimed'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at > NOW()
        RETURNING *`,
      [id, runtime, lease]
    );
    if (updated.rows[0]) return mapRow(updated.rows[0]);
    const current = await this.db.pool.query(
      'SELECT * FROM qa_verifications WHERE id = $1',
      [id]
    );
    const row = current.rows[0];
    if (!row) throw new NotFoundError('QA verification not found');
    if (String(row.claimed_by_runtime) !== String(runtime)) {
      throw new ForbiddenError('QA verification belongs to another runtime');
    }
    throw new ConflictError('QA verification lease is no longer active');
  }

  async complete(qaId, runtimeId, payload = {}) {
    const id = uuid(qaId, 'qaId');
    const runtime = positiveId(runtimeId, 'runtimeId');
    const verdict = normalizeVerdict(payload.verdict);
    const summary = cleanSummary(payload.summary);
    const evidence = cleanEvidence(payload.evidence);
    if (verdict === 'error') {
      return this._completeError(id, runtime, verdict, summary, evidence);
    }
    const updated = await this.db.pool.query(
      `UPDATE qa_verifications
          SET status = 'completed',
              verdict = $3::varchar,
              summary = $4,
              evidence = $5::jsonb,
              failure_streak = CASE WHEN $3::varchar = 'pass' THEN 0 ELSE failure_streak END,
              lease_expires_at = NULL,
              error_code = NULL,
              completed_at = NOW(),
              updated_at = NOW()
        WHERE id = $1
          AND claimed_by_runtime = $2
          AND status = 'claimed'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at > NOW()
        RETURNING *`,
      [id, runtime, verdict, summary, JSON.stringify(evidence)]
    );
    if (updated.rows[0]) {
      await this._emit('qa.completed', updated.rows[0], { verdict });
      if (verdict === 'fail' || verdict === 'partial') {
        await this.fixHandoff(updated.rows[0], summary);
      }
      return mapRow(updated.rows[0]);
    }
    const current = await this.db.pool.query(
      'SELECT * FROM qa_verifications WHERE id = $1',
      [id]
    );
    const row = current.rows[0];
    if (!row) throw new NotFoundError('QA verification not found');
    if (row.claimed_by_runtime != null
        && String(row.claimed_by_runtime) !== String(runtime)) {
      throw new ForbiddenError('QA verification belongs to another runtime');
    }
    if (row.status === 'completed' && row.verdict === verdict) return mapRow(row);
    if (row.status === 'cancelled') {
      throw new ConflictError('QA verification is stale or cancelled');
    }
    throw new ConflictError('QA verification lease is no longer active');
  }

  async _completeError(id, runtime, verdict, summary, evidence) {
    const policy = await this._resolveQaPolicyForQa(id);
    const updated = await this.db.pool.query(
      `UPDATE qa_verifications
          SET status = CASE
                WHEN ($5::int > 0 AND failure_streak + 1 >= $5::int)
                  OR ($6::int > 0 AND (retry_count >= $6::int OR attempts >= $9::int))
                THEN 'failed'
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int THEN 'queued'
                ELSE 'completed'
              END,
              verdict = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN NULL ELSE 'error' END,
              summary = $3,
              evidence = $4::jsonb,
              failure_streak = failure_streak + 1,
              retry_count = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN retry_count + 1 ELSE retry_count END,
              next_attempt_at = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN NOW() + (LEAST($8::int, $7::int * (1 << LEAST(retry_count, 10)))
                  * INTERVAL '1 second')
                ELSE NULL END,
              last_failure_kind = 'error_verdict',
              error_code = CASE
                WHEN $5::int > 0 AND failure_streak + 1 >= $5::int THEN 'quarantined'
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int THEN NULL
                WHEN $6::int > 0 THEN 'retry_exhausted'
                ELSE error_code
              END,
              lease_expires_at = NULL,
              completed_at = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN NULL ELSE NOW() END,
              updated_at = NOW()
        WHERE id = $1
          AND claimed_by_runtime = $2
          AND status = 'claimed'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at > NOW()
        RETURNING *`,
      [id, runtime, summary, JSON.stringify(evidence),
        policy.quarantine_threshold, policy.max_retries,
        policy.retry_backoff_seconds, RETRY_BACKOFF_CAP_SECONDS, MAX_ATTEMPTS]
    );
    if (updated.rows[0]) {
      await this._afterRetryableFailure(updated.rows[0], 'error_verdict', policy);
      return mapRow(updated.rows[0]);
    }
    const current = await this.db.pool.query(
      'SELECT * FROM qa_verifications WHERE id = $1',
      [id]
    );
    const row = current.rows[0];
    if (!row) throw new NotFoundError('QA verification not found');
    if (row.claimed_by_runtime != null
        && String(row.claimed_by_runtime) !== String(runtime)) {
      throw new ForbiddenError('QA verification belongs to another runtime');
    }
    if (row.status === 'completed' && row.verdict === verdict) return mapRow(row);
    if (row.status === 'cancelled') {
      throw new ConflictError('QA verification is stale or cancelled');
    }
    throw new ConflictError('QA verification lease is no longer active');
  }

  async _failRetryable(id, runtime, errorCode, summary) {
    const policy = await this._resolveQaPolicyForQa(id);
    const updated = await this.db.pool.query(
      `UPDATE qa_verifications
          SET status = CASE
                WHEN ($5::int > 0 AND failure_streak + 1 >= $5::int)
                  OR ($6::int > 0 AND (retry_count >= $6::int OR attempts >= $9::int))
                THEN 'failed'
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int THEN 'queued'
                ELSE 'failed'
              END,
              verdict = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN NULL ELSE 'error' END,
              summary = $4,
              failure_streak = failure_streak + 1,
              retry_count = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN retry_count + 1 ELSE retry_count END,
              next_attempt_at = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN NOW() + (LEAST($8::int, $7::int * (1 << LEAST(retry_count, 10)))
                  * INTERVAL '1 second')
                ELSE NULL END,
              last_failure_kind = 'failed_job',
              error_code = CASE
                WHEN $5::int > 0 AND failure_streak + 1 >= $5::int THEN 'quarantined'
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int THEN NULL
                WHEN $6::int > 0 THEN 'retry_exhausted'
                ELSE $3
              END,
              lease_expires_at = NULL,
              completed_at = CASE
                WHEN $6::int > 0 AND retry_count < $6::int AND attempts < $9::int
                  AND NOT ($5::int > 0 AND failure_streak + 1 >= $5::int)
                THEN NULL ELSE NOW() END,
              updated_at = NOW()
        WHERE id = $1
          AND claimed_by_runtime = $2
          AND status = 'claimed'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at > NOW()
        RETURNING *`,
      [id, runtime, errorCode, summary, policy.quarantine_threshold,
        policy.max_retries, policy.retry_backoff_seconds,
        RETRY_BACKOFF_CAP_SECONDS, MAX_ATTEMPTS]
    );
    if (updated.rows[0]) {
      await this._afterRetryableFailure(updated.rows[0], 'failed_job', policy);
      return mapRow(updated.rows[0]);
    }
    const current = await this.db.pool.query(
      'SELECT * FROM qa_verifications WHERE id = $1',
      [id]
    );
    const row = current.rows[0];
    if (!row) throw new NotFoundError('QA verification not found');
    if (row.claimed_by_runtime != null
        && String(row.claimed_by_runtime) !== String(runtime)) {
      throw new ForbiddenError('QA verification belongs to another runtime');
    }
    if (row.status === 'failed' || row.status === 'completed') return mapRow(row);
    if (row.status === 'cancelled') {
      throw new ConflictError('QA verification is stale or cancelled');
    }
    throw new ConflictError('QA verification lease is no longer active');
  }

  async fail(qaId, runtimeId, payload = {}) {
    const id = uuid(qaId, 'qaId');
    const runtime = positiveId(runtimeId, 'runtimeId');
    const errorCode = cleanErrorCode(payload.errorCode ?? payload.error_code);
    const summary = cleanSummary(payload.summary ?? 'QA verification failed', false);
    if (isRetryableQaErrorCode(errorCode)) {
      return this._failRetryable(id, runtime, errorCode, summary);
    }
    const updated = await this.db.pool.query(
      `UPDATE qa_verifications
          SET status = 'failed',
              verdict = 'error',
              summary = $4,
              error_code = $3,
              lease_expires_at = NULL,
              completed_at = NOW(),
              updated_at = NOW()
        WHERE id = $1
          AND claimed_by_runtime = $2
          AND status = 'claimed'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at > NOW()
        RETURNING *`,
      [id, runtime, errorCode, summary]
    );
    if (updated.rows[0]) {
      await this._emit('qa.failed', updated.rows[0], { errorCode });
      return mapRow(updated.rows[0]);
    }
    const current = await this.db.pool.query(
      'SELECT * FROM qa_verifications WHERE id = $1',
      [id]
    );
    const row = current.rows[0];
    if (!row) throw new NotFoundError('QA verification not found');
    if (row.claimed_by_runtime != null
        && String(row.claimed_by_runtime) !== String(runtime)) {
      throw new ForbiddenError('QA verification belongs to another runtime');
    }
    if (row.status === 'failed' || row.status === 'completed') return mapRow(row);
    if (row.status === 'cancelled') {
      throw new ConflictError('QA verification is stale or cancelled');
    }
    throw new ConflictError('QA verification lease is no longer active');
  }

  /**
   * Required-QA merge/approval gate. Returns required:false when the active
   * profile does not require QA, so existing flows are unchanged.
   */
  async evaluateGate(ticketId, headSha = null, { db = this.db.pool } = {}) {
    const id = positiveId(ticketId, 'ticketId');
    const ticket = await db.query(
      `SELECT t.project_id, p.id AS profile_id, p.profile
         FROM tickets t
         JOIN repo_profiles p
           ON p.project_id = t.project_id AND p.status = 'active'
        WHERE t.id = $1 AND t.deleted_at IS NULL
        ORDER BY p.version DESC
        LIMIT 1`,
      [id]
    );
    const row = ticket.rows[0];
    const qaConfig = row && row.profile && row.profile.qa;
    if (!row || !qaConfig || qaConfig.enabled !== true || qaConfig.required !== true) {
      return {
        required: false,
        passed: true,
        reason: null,
        verdict: null,
        qaId: null,
        headSha: optionalSha(headSha),
      };
    }
    let sha = optionalSha(headSha);
    if (!sha) {
      const resolved = await this.resolveHeadSha(id, {}, db);
      sha = resolved ? resolved.headSha : null;
    }
    if (!sha) {
      return {
        required: true,
        passed: false,
        reason: 'qa_required',
        verdict: null,
        qaId: null,
        headSha: null,
      };
    }
    const latest = await db.query(
      `SELECT id, status, verdict
         FROM qa_verifications
        WHERE ticket_id = $1 AND head_sha = $2
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1`,
      [id, sha]
    );
    const qa = latest.rows[0];
    if (qa && qa.status === 'completed' && qa.verdict === 'pass') {
      return {
        required: true,
        passed: true,
        reason: null,
        verdict: qa.verdict,
        qaId: qa.id,
        headSha: sha,
      };
    }
    const failedVerdict = qa
      ? (qa.verdict || (qa.status === 'failed' ? 'error' : null))
      : null;
    return {
      required: true,
      passed: false,
      reason: failedVerdict && ['fail', 'partial', 'error'].includes(failedVerdict)
        ? 'qa_not_passed'
        : 'qa_required',
      status: qa ? qa.status : null,
      verdict: failedVerdict,
      qaId: qa ? qa.id : null,
      headSha: sha,
    };
  }
}

module.exports = new QaVerificationService();
module.exports.QaVerificationService = QaVerificationService;
module.exports.mapRow = mapRow;
module.exports.cleanEvidence = cleanEvidence;
module.exports.normalizeVerdict = normalizeVerdict;
module.exports.defaultFixHandoff = defaultFixHandoff;
module.exports.MAX_EVIDENCE_BYTES = MAX_EVIDENCE_BYTES;
module.exports.mapQuarantineRow = mapQuarantineRow;
