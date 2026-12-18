const { pool, transaction } = require('../db');
const { ValidationError, ConflictError } = require('../errors/HttpError');

/**
 * fg-31a: persistence for harness review attempts.
 *
 * Only `completed` attempts are idempotent per (ticket, SHA); `failed` and
 * stale `started` attempts stay retryable. Findings live in
 * ReviewFindingStore and are consumed by fg-32.
 */

const STATUSES = Object.freeze(['started', 'completed', 'failed']);
const REVIEW_PASSES = Object.freeze(['primary', 'second']);
const VERDICTS = Object.freeze(['approve', 'request_changes', 'comment']);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

function reviewedSha(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('reviewedSha is required');
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value.trim())) {
    throw new ValidationError('reviewedSha must be a 40- or 64-character hexadecimal SHA');
  }
  return value.trim().toLowerCase();
}

function roundValue(value) {
  if (value == null) return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ValidationError('round must be a non-negative integer');
  }
  return parsed;
}

function optionalText(value, field, max = 255) {
  if (value == null) return null;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`${field} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new ValidationError(`${field} exceeds ${max} characters`);
  }
  return trimmed;
}

function optionalNonNegativeInt(value, field) {
  if (value == null) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ValidationError(`${field} must be a non-negative integer`);
  }
  return parsed;
}

function verdictValue(value) {
  if (!VERDICTS.includes(value)) {
    throw new ValidationError(`verdict must be one of: ${VERDICTS.join(', ')}`);
  }
  return value;
}

function statusValue(value) {
  if (!STATUSES.includes(value)) {
    throw new ValidationError(`status must be one of: ${STATUSES.join(', ')}`);
  }
  return value;
}

function reviewPassValue(value) {
  const pass = value == null ? 'primary' : String(value).toLowerCase();
  if (!REVIEW_PASSES.includes(pass)) {
    throw new ValidationError(`reviewPass must be one of: ${REVIEW_PASSES.join(', ')}`);
  }
  return pass;
}

function listOptions({ limit = DEFAULT_LIMIT, offset = 0, status = null } = {}) {
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIMIT) {
    throw new ValidationError(`limit must be between 1 and ${MAX_LIMIT}`);
  }
  const parsedOffset = Number(offset);
  if (!Number.isInteger(parsedOffset) || parsedOffset < 0) {
    throw new ValidationError('offset must be a non-negative integer');
  }
  return {
    limit: parsedLimit,
    offset: parsedOffset,
    status: status == null ? null : statusValue(status),
  };
}

function normalizeStart({
  ticketId,
  reviewedSha: sha,
  round = 0,
  provider = null,
  model = null,
  reviewPass = 'primary',
  parentAttemptId = null,
  triggerReason = null,
  promptVersion = null,
  reviewerRuntimeId = null,
  reviewerSessionId = null,
  reviewerKind = null,
} = {}) {
  const ticket = positiveId(ticketId, 'ticketId');
  const reviewed = reviewedSha(sha);
  const roundNumber = roundValue(round);
  const providerName = optionalText(provider, 'provider');
  const modelName = optionalText(model, 'model');
  const pass = reviewPassValue(reviewPass);
  const parent = parentAttemptId == null ? null : uuid(parentAttemptId, 'parentAttemptId');
  const trigger = optionalText(triggerReason, 'triggerReason', 255);
  const prompt = optionalText(promptVersion, 'promptVersion', 64);
  const reviewerRuntime = reviewerRuntimeId == null
    ? null
    : positiveId(reviewerRuntimeId, 'reviewerRuntimeId');
  const reviewerSession = optionalText(reviewerSessionId, 'reviewerSessionId', 255);
  const reviewerKindValue = reviewerKind == null ? null : String(reviewerKind).trim().toLowerCase();
  if (reviewerKindValue !== null && !['agent', 'human'].includes(reviewerKindValue)) {
    throw new ValidationError('reviewerKind must be agent or human');
  }
  if (pass === 'second' && !parent) {
    throw new ValidationError('parentAttemptId is required for a second review pass');
  }
  if (pass !== 'second' && parent) {
    throw new ValidationError('only a second review pass may link a parent attempt');
  }
  return {
    ticket, reviewed, roundNumber, providerName, modelName,
    pass, parent, trigger, prompt,
    reviewerRuntime, reviewerSession, reviewerKindValue,
  };
}

async function assertParent(parent, ticket, reviewed, db) {
  if (!parent) return null;
  const parentResult = await db.query(
    `SELECT id, ticket_id, reviewed_sha, review_pass, status, round
       FROM ticket_review_attempts
      WHERE id = $1`,
    [parent]
  );
  const parentRow = parentResult.rows[0];
  if (!parentRow) {
    throw new ValidationError('parent attempt not found');
  }
  if (String(parentRow.ticket_id) !== String(ticket)
      || String(parentRow.reviewed_sha).toLowerCase() !== reviewed
      || parentRow.review_pass !== 'primary'
      || parentRow.status !== 'completed') {
    throw new ValidationError(
      'parent attempt must be a completed primary attempt for the same ticket and SHA'
    );
  }
  return parentRow;
}

/** The second pass mirrors the primary attempt's fix round for accounting. */
function withParentRound(normalized, parentRow) {
  if (normalized.pass !== 'second' || !parentRow) return normalized;
  return { ...normalized, roundNumber: roundValue(parentRow.round) };
}

function insertAttempt(db, normalized) {
  return db.query(
    `INSERT INTO ticket_review_attempts
       (ticket_id, reviewed_sha, status, round, provider, model,
        review_pass, parent_attempt_id, trigger_reason, prompt_version,
        reviewer_runtime_id, reviewer_session_id, reviewer_kind)
     VALUES ($1, $2, 'started', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      normalized.ticket,
      normalized.reviewed,
      normalized.roundNumber,
      normalized.providerName,
      normalized.modelName,
      normalized.pass,
      normalized.parent,
      normalized.trigger,
      normalized.prompt,
      normalized.reviewerRuntime,
      normalized.reviewerSession,
      normalized.reviewerKindValue,
    ]
  );
}

async function start(input, db = pool) {
  const normalized = normalizeStart(input);
  const parent = await assertParent(
    normalized.parent, normalized.ticket, normalized.reviewed, db);
  const { rows } = await insertAttempt(db, withParentRound(normalized, parent));
  return rows[0];
}

/**
 * fg-138: atomically begin one review for a ticket/SHA/pass.
 *
 * A select-then-insert let two concurrent starts create two open attempts (the
 * completed index only protects the final row). The advisory lock serialises
 * the check and insert per ticket/SHA/pass; the open row is also locked.
 *
 * @returns {{attempt: object, completed: boolean, reused: boolean}}
 */
function advisoryKey(ticket, reviewedSha, reviewPass) {
  return `review-attempt:${ticket}:${reviewedSha}:${reviewPass}`;
}

/**
 * Take the per-(ticket, SHA, pass) advisory lock. Every operation that can
 * create or complete an attempt must call this before locking the row, so the
 * lock order is always advisory -> row. A completion that skips it can race a
 * begin into inserting a second started attempt after the completed row is
 * visible (fg-138 follow-up).
 */
async function lockAttempt(ticketId, reviewedShaValue, reviewPass = 'primary', db = pool) {
  const ticket = positiveId(ticketId, 'ticketId');
  const sha = reviewedSha(reviewedShaValue);
  const pass = reviewPassValue(reviewPass);
  await db.query(
    'SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',
    [advisoryKey(ticket, sha, pass)]
  );
}

async function begin(input) {
  const normalized = normalizeStart(input);
  return transaction(async (client) => {
    await lockAttempt(
      normalized.ticket, normalized.reviewed, normalized.pass, client);
    const completed = await client.query(
      `SELECT * FROM ticket_review_attempts
        WHERE ticket_id = $1
          AND reviewed_sha = $2
          AND review_pass = $3
          AND status = 'completed'
        ORDER BY completed_at DESC
        LIMIT 1`,
      [normalized.ticket, normalized.reviewed, normalized.pass]
    );
    if (completed.rows[0]) {
      return { attempt: completed.rows[0], completed: true, reused: true };
    }
    const open = await client.query(
      `SELECT * FROM ticket_review_attempts
        WHERE ticket_id = $1
          AND reviewed_sha = $2
          AND review_pass = $3
          AND status = 'started'
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE`,
      [normalized.ticket, normalized.reviewed, normalized.pass]
    );
    if (open.rows[0]) {
      return { attempt: open.rows[0], completed: false, reused: true };
    }
    const parent = await assertParent(
      normalized.parent, normalized.ticket, normalized.reviewed, client);
    const { rows } = await insertAttempt(client, withParentRound(normalized, parent));
    return { attempt: rows[0], completed: false, reused: false };
  });
}

async function complete(id, completion = {}, db = null) {
  const {
    verdict,
    verification = null,
    githubReviewId = null,
    tokensIn = null,
    tokensOut = null,
    durationMs = null,
  } = completion;
  const attemptId = uuid(id, 'id');
  const result = verdictValue(verdict);
  const reviewId = githubReviewId == null ? null : positiveId(githubReviewId, 'githubReviewId');
  const input = optionalNonNegativeInt(tokensIn, 'tokensIn');
  const output = optionalNonNegativeInt(tokensOut, 'tokensOut');
  const duration = optionalNonNegativeInt(durationMs, 'durationMs');
  const values = [attemptId, result, verification, reviewId, input, output, duration];

  // A supplied client means the caller already holds the advisory lock and is
  // responsible for the transaction (the completion route).
  if (db) return completeWithClient(db, values, { recoverable: false });

  try {
    return await transaction(async (client) => {
      const current = await findById(attemptId, client);
      if (!current) return null;
      await lockAttempt(
        current.ticket_id, current.reviewed_sha, current.review_pass, client);
      return completeWithClient(client, values, { recoverable: true });
    });
  } catch (error) {
    if (error.code !== '23505') throw error;
    const duplicate = await findById(attemptId);
    if (!duplicate) {
      throw new ConflictError('A completed review already exists for this ticket and SHA');
    }
    await fail(attemptId, 'duplicate completed review');
    const existing = await findCompleted(
      duplicate.ticket_id, duplicate.reviewed_sha, duplicate.review_pass);
    if (existing) return existing;
    throw new ConflictError('A completed review already exists for this ticket and SHA');
  }
}

async function completeWithClient(db, values, { recoverable }) {
  try {
    const { rows } = await db.query(
      `UPDATE ticket_review_attempts
          SET status = 'completed',
              verdict = $2,
              verification = $3,
              github_review_id = COALESCE($4, github_review_id),
              tokens_in = $5,
              tokens_out = $6,
              duration_ms = $7,
              failure_reason = NULL,
              completed_at = NOW()
        WHERE id = $1 AND status IN ('started', 'failed')
        RETURNING *`,
      values
    );
    if (rows[0]) return rows[0];
    // Already completed (or concurrently completed) is an idempotent success.
    const current = await findById(values[0], db);
    return current && current.status === 'completed' ? current : null;
  } catch (error) {
    if (error.code !== '23505') throw error;
    if (recoverable) throw error;
    throw new ConflictError('A completed review already exists for this ticket and SHA');
  }
}

async function fail(id, reason) {
  const attemptId = uuid(id, 'id');
  const failure = optionalText(reason, 'reason', 2000);
  if (!failure) {
    throw new ValidationError('reason is required');
  }
  const { rows } = await pool.query(
    `UPDATE ticket_review_attempts
        SET status = 'failed',
            failure_reason = $2,
            completed_at = NOW()
      WHERE id = $1 AND status IN ('started', 'failed')
      RETURNING *`,
    [attemptId, failure]
  );
  return rows[0] || null;
}

async function findById(id, db = pool, { forUpdate = false } = {}) {
  const attemptId = uuid(id, 'id');
  const { rows } = await db.query(
    'SELECT * FROM ticket_review_attempts WHERE id = $1' + (forUpdate ? ' FOR UPDATE' : ''),
    [attemptId]
  );
  return rows[0] || null;
}

async function findCompleted(ticketId, reviewedShaValue, reviewPass = 'primary') {
  const ticket = positiveId(ticketId, 'ticketId');
  const sha = reviewedSha(reviewedShaValue);
  const pass = reviewPassValue(reviewPass);
  const { rows } = await pool.query(
    `SELECT * FROM ticket_review_attempts
      WHERE ticket_id = $1
        AND reviewed_sha = $2
        AND review_pass = $3
        AND status = 'completed'
      ORDER BY completed_at DESC
      LIMIT 1`,
    [ticket, sha, pass]
  );
  return rows[0] || null;
}

/**
 * fg-138: reuse the open attempt when a reviewer retries the same SHA. A
 * started row from a crashed run is reclaimed instead of creating a second
 * attempt, so the GitHub body marker (attempt id) still matches.
 */
async function findOpen(ticketId, reviewedShaValue, reviewPass = 'primary') {
  const ticket = positiveId(ticketId, 'ticketId');
  const sha = reviewedSha(reviewedShaValue);
  const pass = reviewPassValue(reviewPass);
  const { rows } = await pool.query(
    `SELECT * FROM ticket_review_attempts
      WHERE ticket_id = $1
        AND reviewed_sha = $2
        AND review_pass = $3
        AND status = 'started'
      ORDER BY created_at DESC
      LIMIT 1`,
    [ticket, sha, pass]
  );
  return rows[0] || null;
}

async function listForTicket(ticketId, options = {}) {
  const ticket = positiveId(ticketId, 'ticketId');
  const { limit, offset, status } = listOptions(options);
  const { rows } = await pool.query(
    `SELECT * FROM ticket_review_attempts
      WHERE ticket_id = $1
        AND ($2::text IS NULL OR status = $2)
      ORDER BY created_at DESC
      LIMIT $3 OFFSET $4`,
    [ticket, status, limit, offset]
  );
  return rows;
}

module.exports = {
  STATUSES,
  REVIEW_PASSES,
  VERDICTS,
  start,
  begin,
  lockAttempt,
  complete,
  fail,
  findById,
  findCompleted,
  findOpen,
  listForTicket,
};
