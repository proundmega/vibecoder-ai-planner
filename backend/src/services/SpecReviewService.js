const crypto = require('crypto');
const { pool } = require('../db');
const { NotFoundError, ValidationError, ConflictError } = require('../errors/HttpError');
const AutonomyPolicyService = require('./AutonomyPolicyService');

/**
 * fg-52 core: structured spec review and the spec-revision gate.
 *
 * The canonical spec is the ticket's planning files. A review is bound to the
 * exact revision hash; any planning change invalidates it. The model call
 * lives in the agent; this service validates and persists the structured
 * result and enforces the bounded-review-round policy.
 */

const VERDICTS = Object.freeze(['approve', 'request_changes']);
const SEVERITIES = Object.freeze(['blocking', 'warning', 'info']);

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function text(value, field, max = 500) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`${field} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ValidationError(`${field} exceeds ${max} characters`);
  return trimmed;
}

function optionalText(value, field, max = 500) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ValidationError(`${field} exceeds ${max} characters`);
  return trimmed || null;
}

function normalizeFinding(finding, index) {
  if (!finding || typeof finding !== 'object' || Array.isArray(finding)) {
    throw new ValidationError(`findings[${index}] must be an object`);
  }
  const severity = optionalText(finding.severity, `findings[${index}].severity`, 32) || 'warning';
  if (!SEVERITIES.includes(severity)) {
    throw new ValidationError(
      `findings[${index}].severity must be one of: ${SEVERITIES.join(', ')}`);
  }
  return {
    severity,
    section: optionalText(finding.section, `findings[${index}].section`, 120),
    message: text(finding.message, `findings[${index}].message`, 4000),
    suggestion: optionalText(finding.suggestion, `findings[${index}].suggestion`, 4000),
  };
}

function normalizeFindings(findings) {
  if (findings == null) return [];
  if (!Array.isArray(findings)) throw new ValidationError('findings must be an array');
  if (findings.length > 200) throw new ValidationError('findings exceeds 200 entries');
  return findings.map(normalizeFinding);
}

async function planningRows(ticketId, db = pool) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (file_key) file_key, content, version
       FROM ticket_planning
      WHERE ticket_id = $1
      ORDER BY file_key ASC, version DESC`,
    [ticketId]
  );
  return rows;
}

async function currentRevision(ticketId) {
  const id = positiveId(ticketId, 'ticketId');
  const rows = await planningRows(id);
  if (rows.length === 0) {
    throw new ValidationError('ticket has no planning spec to review');
  }
  const canonical = rows.map((row) => ({
    key: row.file_key,
    content: String(row.content || ''),
  }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

async function maxRoundsForTicket(ticketId) {
  const { rows } = await pool.query(
    'SELECT project_id FROM tickets WHERE id = $1 AND deleted_at IS NULL',
    [ticketId]
  );
  if (!rows[0]) throw new NotFoundError('Ticket not found');
  const policy = await AutonomyPolicyService.getProjectPolicy(rows[0].project_id);
  return policy.maxReviewRounds;
}

async function recordReview(ticketId, input = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const revision = await currentRevision(id);
  if (input.specRevision != null && String(input.specRevision) !== revision) {
    throw new ConflictError('The spec changed; re-review the current revision');
  }
  const verdict = String(input.verdict || '').trim().toLowerCase();
  if (!VERDICTS.includes(verdict)) {
    throw new ValidationError(`verdict must be one of: ${VERDICTS.join(', ')}`);
  }
  const findings = normalizeFindings(input.findings);
  if (verdict === 'approve' && findings.some((finding) => finding.severity === 'blocking')) {
    throw new ValidationError('an approve verdict cannot contain blocking findings');
  }
  const nextResult = await pool.query(
    `SELECT COALESCE(MAX(round), -1) + 1 AS next_round
       FROM ticket_spec_reviews
      WHERE ticket_id = $1 AND spec_revision = $2`,
    [id, revision]
  );
  const nextRound = Number(nextResult.rows[0]?.next_round ?? 0);
  if (input.round != null && Number(input.round) !== nextRound) {
    throw new ConflictError(
      `spec review round must be ${nextRound} for this revision`);
  }
  const maxRounds = await maxRoundsForTicket(id);
  if (nextRound > maxRounds) {
    throw new ConflictError(
      `spec review round ${nextRound} exceeds the project limit of ${maxRounds}`);
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO ticket_spec_reviews
         (ticket_id, spec_revision, round, verdict, findings,
          reviewer_agent, reviewer_model)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
       RETURNING *`,
      [
        id,
        revision,
        nextRound,
        verdict,
        JSON.stringify(findings),
        optionalText(input.reviewerAgent, 'reviewerAgent', 255),
        optionalText(input.reviewerModel, 'reviewerModel', 255),
      ]
    );
    return rows[0];
  } catch (error) {
    if (error.code === '23505') {
      throw new ConflictError('That spec review round was already recorded; retry');
    }
    throw error;
  }
}

async function latestReview(ticketId, revision = null) {
  const id = positiveId(ticketId, 'ticketId');
  const sha = revision == null ? null : String(revision);
  const { rows } = await pool.query(
    `SELECT * FROM ticket_spec_reviews
      WHERE ticket_id = $1
        AND ($2::text IS NULL OR spec_revision = $2)
      ORDER BY created_at DESC
      LIMIT 1`,
    [id, sha]
  );
  return rows[0] || null;
}

async function assertApproved(ticketId, revision) {
  const review = await latestReview(ticketId, revision);
  if (!review || review.verdict !== 'approve') {
    throw new ConflictError('The current spec has no approved review');
  }
  const blocking = (review.findings || []).some(
    (finding) => finding && finding.severity === 'blocking');
  if (blocking) {
    throw new ConflictError('The current spec review has unresolved blocking findings');
  }
  return review;
}

module.exports = {
  VERDICTS,
  SEVERITIES,
  currentRevision,
  recordReview,
  latestReview,
  assertApproved,
};
