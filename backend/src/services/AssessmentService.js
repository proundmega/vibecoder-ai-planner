const { pool } = require('../db');
const { NotFoundError, ValidationError, ConflictError } = require('../errors/HttpError');
const SpecReviewService = require('./SpecReviewService');

/**
 * fg-52 core: effort/risk/confidence assessment bound to the reviewed spec.
 *
 * Effort is one input, never the sole authority. A low-confidence or
 * out-of-band assessment cannot authorize autonomy.
 */

const BANDS = Object.freeze(['low', 'medium', 'high']);

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function score(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
    throw new ValidationError(`${field} must be an integer between 0 and 100`);
  }
  return parsed;
}

function confidence(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new ValidationError('confidence must be between 0 and 1');
  }
  return Math.round(parsed * 100) / 100;
}

function text(value, field, max = 8000) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`${field} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ValidationError(`${field} exceeds ${max} characters`);
  return trimmed;
}

function optionalText(value, field, max = 255) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ValidationError(`${field} exceeds ${max} characters`);
  return trimmed || null;
}

function stringArray(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new ValidationError(`${field} must be an array`);
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ValidationError(`${field}[${index}] must be a non-empty string`);
    }
    return item.trim().slice(0, 2000);
  }).slice(0, 100);
}

function signals(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('signals must be an object');
  }
  return value;
}

/** Effort and risk are separate axes; the higher band wins. */
function deriveBand(effort, risk) {
  const bandFor = (value) => {
    if (value <= 40) return 'low';
    if (value <= 70) return 'medium';
    return 'high';
  };
  const effortBand = bandFor(effort);
  const riskBand = bandFor(risk);
  const rank = { low: 0, medium: 1, high: 2 };
  return rank[riskBand] >= rank[effortBand] ? riskBand : effortBand;
}

async function recordAssessment(ticketId, input = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const revision = await SpecReviewService.currentRevision(id);
  if (input.specRevision != null && String(input.specRevision) !== revision) {
    throw new ConflictError('The spec changed; re-score the current revision');
  }
  await SpecReviewService.assertApproved(id, revision);

  const effort = score(input.effort, 'effort');
  const risk = score(input.risk, 'risk');
  const confidenceValue = confidence(input.confidence);
  const band = input.band == null ? deriveBand(effort, risk) : String(input.band).toLowerCase();
  if (!BANDS.includes(band)) {
    throw new ValidationError(`band must be one of: ${BANDS.join(', ')}`);
  }
  if (band !== deriveBand(effort, risk)) {
    throw new ValidationError(
      `band '${band}' does not match effort/risk (${deriveBand(effort, risk)})`);
  }

  const { rows } = await pool.query(
    `INSERT INTO ticket_assessments
       (ticket_id, spec_revision, effort, risk, confidence, band, signals,
        missing_info, rationale, estimator_agent, estimator_model)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
     RETURNING *`,
    [
      id,
      revision,
      effort,
      risk,
      confidenceValue,
      band,
      JSON.stringify(signals(input.signals)),
      stringArray(input.missingInfo, 'missingInfo'),
      text(input.rationale, 'rationale'),
      optionalText(input.estimatorAgent, 'estimatorAgent'),
      optionalText(input.estimatorModel, 'estimatorModel'),
    ]
  );
  return rows[0];
}

async function latestAssessment(ticketId, revision = null) {
  const id = positiveId(ticketId, 'ticketId');
  const sha = revision == null ? null : String(revision);
  const { rows } = await pool.query(
    `SELECT * FROM ticket_assessments
      WHERE ticket_id = $1
        AND ($2::text IS NULL OR spec_revision = $2)
      ORDER BY created_at DESC
      LIMIT 1`,
    [id, sha]
  );
  return rows[0] || null;
}

async function assertFresh(ticketId, revision) {
  const assessment = await latestAssessment(ticketId, revision);
  if (!assessment) {
    throw new ConflictError('The current spec has no assessment');
  }
  if (assessment.spec_revision !== revision) {
    throw new ConflictError('The assessment is stale; re-score the current revision');
  }
  return assessment;
}

module.exports = {
  BANDS,
  deriveBand,
  recordAssessment,
  latestAssessment,
  assertFresh,
};
