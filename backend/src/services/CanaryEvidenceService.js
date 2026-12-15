const { pool } = require('../db');
const { ConflictError, ValidationError } = require('../errors/HttpError');

/**
 * fg-139: append-only pre-canary evidence.
 *
 * A project may enable `auto_approve`/`auto_merge_low_risk` only while one
 * current record of each kind exists. Platform-wide records (project_id NULL)
 * can satisfy the earlier stage advance; project records are preferred.
 */

const KINDS = Object.freeze(['shadow_smoke', 'calibration', 'security_review']);
const STATUSES = Object.freeze(['active', 'superseded', 'rejected']);

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function kindValue(value) {
  const kind = String(value || '').trim();
  if (!KINDS.includes(kind)) {
    throw new ValidationError(`kind must be one of: ${KINDS.join(', ')}`);
  }
  return kind;
}

function futureDate(value, field) {
  const parsed = value instanceof Date ? value : new Date(value);
  if (!value || Number.isNaN(parsed.getTime())) {
    throw new ValidationError(`${field} must be a valid date`);
  }
  if (parsed.getTime() <= Date.now()) {
    throw new ValidationError(`${field} must be in the future`);
  }
  return parsed;
}

function evidenceValue(value) {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('evidence must be an object');
  }
  return value;
}

function normalize(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id == null ? null : Number(row.project_id),
    kind: row.kind,
    status: row.status,
    evidence: row.evidence || {},
    actorType: row.actor_type,
    actorId: row.actor_id == null ? null : String(row.actor_id),
    recordedBy: row.recorded_by == null ? null : Number(row.recorded_by),
    recordedAt: row.recorded_at,
    expiresAt: row.expires_at,
  };
}

async function record(projectId, payload = {}, {
  actorType = 'human',
  actorId = null,
  recordedBy = null,
} = {}) {
  const id = projectId == null ? null : positiveId(projectId, 'projectId');
  const kind = kindValue(payload.kind);
  const evidence = evidenceValue(payload.evidence);
  const expiresAt = futureDate(payload.expiresAt, 'expiresAt');
  if (kind === 'security_review' && actorType !== 'human') {
    throw new ValidationError('security_review requires a human approver');
  }
  if (!['system', 'agent', 'human'].includes(actorType)) {
    throw new ValidationError('actorType must be system, agent or human');
  }
  const { rows } = await pool.query(
    `INSERT INTO autonomy_canary_evidence
       (project_id, kind, evidence, actor_type, actor_id, recorded_by, expires_at)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)
     RETURNING *`,
    [
      id,
      kind,
      JSON.stringify(evidence),
      actorType,
      actorId == null ? null : String(actorId),
      recordedBy,
      expiresAt,
    ]
  );
  return normalize(rows[0]);
}

async function list(projectId, { kind = null, limit = 20 } = {}) {
  const id = projectId == null ? null : positiveId(projectId, 'projectId');
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
    throw new ValidationError('limit must be between 1 and 100');
  }
  const filter = kind == null ? null : kindValue(kind);
  const { rows } = await pool.query(
    `SELECT *
       FROM autonomy_canary_evidence
      WHERE (($1::bigint IS NULL AND project_id IS NULL) OR project_id = $1)
        AND ($2::text IS NULL OR kind = $2)
      ORDER BY recorded_at DESC
      LIMIT $3`,
    [id, filter, parsedLimit]
  );
  return rows.map(normalize);
}

/**
 * Latest active, unexpired record per kind. A project-specific record wins
 * over a platform-wide record for the same kind.
 */
async function current(projectId, { now = new Date() } = {}) {
  const id = projectId == null ? null : positiveId(projectId, 'projectId');
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (kind) *
       FROM autonomy_canary_evidence
      WHERE status = 'active'
        AND expires_at > $2
        AND (($1::bigint IS NULL AND project_id IS NULL)
             OR ($1::bigint IS NOT NULL AND (project_id = $1 OR project_id IS NULL)))
      ORDER BY kind, (project_id IS NULL) ASC, recorded_at DESC`,
    [id, now]
  );
  const evidence = {};
  for (const row of rows) evidence[row.kind] = normalize(row);
  return evidence;
}

async function gate(projectId, options = {}) {
  const evidence = await current(projectId, options);
  const missing = KINDS.filter((kind) => !evidence[kind]);
  return { ok: missing.length === 0, missing, evidence };
}

async function requireComplete(projectId, options = {}) {
  const result = await gate(projectId, options);
  if (result.ok) return result;
  const error = new ConflictError('Canary evidence is missing or expired');
  error.code = 'CANARY_EVIDENCE_MISSING';
  error.details = { missing: result.missing };
  throw error;
}

module.exports = {
  KINDS,
  STATUSES,
  record,
  list,
  current,
  gate,
  requireComplete,
};
