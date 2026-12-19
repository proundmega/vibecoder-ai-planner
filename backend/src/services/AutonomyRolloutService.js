const crypto = require('crypto');
const { pool, transaction } = require('../db');
const CanaryEvidenceService = require('./CanaryEvidenceService');
const AutonomyRiskService = require('./AutonomyRiskService');
const { redactPayload, redactText } = require('../utils/harnessRedaction');
const logger = require('../utils/logger');
const {
  ValidationError,
  NotFoundError,
  ConflictError,
} = require('../errors/HttpError');

/**
 * fg-156: multi-project rollout cohorts, deterministic percentage assignment
 * and pause/downgrade triggers built on fg-139's stage/allowlist/evidence keys.
 *
 * Cohort and pause controls are super-admin-only at the route layer. A pause
 * or missing D14/evidence state always removes effective auto action in favor
 * of a human/shadow decision; no cohort can bypass the fg-139 baseline.
 */

const STAGES = Object.freeze(['off', 'auto_approve', 'low_risk']);
const STAGE_RANK = Object.freeze({ off: 0, auto_approve: 1, low_risk: 2 });
const MODE_REQUIRED_STAGE = Object.freeze({
  off: 'off',
  shadow: 'off',
  auto_approve: 'auto_approve',
  auto_merge_low_risk: 'low_risk',
});
const DEFAULT_WINDOW_DAYS = 7;
const DEFAULT_SWEEP_LIMIT = 100;
const MAX_SWEEP_LIMIT = 500;

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuidValue(value, field) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new ValidationError(`${field} must be a UUID`);
  }
  return value;
}

function normalizeStage(value) {
  const stage = String(value || 'off').trim().toLowerCase();
  return STAGES.includes(stage) ? stage : 'off';
}

function validateStage(value) {
  const stage = String(value || '').trim().toLowerCase();
  if (!STAGES.includes(stage)) {
    throw new ValidationError(`stage must be one of: ${STAGES.join(', ')}`);
  }
  return stage;
}

function cohortBucket(projectId, epoch = 1, salt = '') {
  const id = positiveId(projectId, 'projectId');
  const e = Number(epoch);
  if (!Number.isInteger(e) || e < 1) {
    throw new ValidationError('rolloutEpoch must be a positive integer');
  }
  const digest = crypto
    .createHash('sha256')
    .update(`cohort:${e}:${id}:${salt || ''}`)
    .digest();
  return digest.readUInt32BE(0) % 10000;
}

function isProjectInCohort(cohort, projectId, explicitProjectIds = [], { salt = '' } = {}) {
  if (!cohort || cohort.active === false) return false;
  const id = positiveId(projectId, 'projectId');
  if (Array.isArray(explicitProjectIds)
      && explicitProjectIds.some((entry) => String(entry) === String(id))) {
    return true;
  }
  const percentage = Number(cohort.percentage);
  if (!Number.isFinite(percentage) || percentage <= 0) return false;
  if (percentage >= 100) return true;
  return cohortBucket(
    id,
    cohort.rollout_epoch ?? cohort.rolloutEpoch ?? 1,
    salt
  ) < Math.round(percentage * 100);
}

function selectCohortForProject(cohorts, membershipsByCohort = {}, projectId, { salt = '' } = {}) {
  const active = (Array.isArray(cohorts) ? cohorts : [])
    .filter((cohort) => cohort && cohort.active !== false)
    .slice()
    .sort((a, b) => {
      const pos = Number(a.position || 0) - Number(b.position || 0);
      if (pos !== 0) return pos;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  for (const cohort of active) {
    const explicit = membershipsByCohort instanceof Map
      ? (membershipsByCohort.get(String(cohort.id)) || [])
      : (membershipsByCohort?.[cohort.id] || membershipsByCohort?.[cohort.id] || []);
    if (isProjectInCohort(cohort, projectId, explicit, { salt })) {
      return cohort;
    }
  }
  return null;
}

function effectiveStage(globalStage, cohort) {
  const normalizedGlobal = normalizeStage(globalStage);
  if (!cohort) return normalizedGlobal;
  const cohortStage = normalizeStage(cohort.stage);
  return STAGE_RANK[cohortStage] < STAGE_RANK[normalizedGlobal]
    ? cohortStage
    : normalizedGlobal;
}

function d14Current(evidenceGate) {
  if (!evidenceGate || evidenceGate.ok !== true) return false;
  const shadow = evidenceGate.evidence && evidenceGate.evidence.shadow_smoke;
  if (shadow && shadow.evidence && shadow.evidence.d14 === false) return false;
  return true;
}

function rate(numerator, denominator) {
  const top = Number(numerator) || 0;
  const bottom = Number(denominator) || 0;
  return bottom > 0 ? Math.round((top / bottom) * 10000) / 10000 : 0;
}

function deriveTriggerReasons({
  metrics = {},
  thresholds = {},
  evidenceGate = null,
  killSwitch = false,
} = {}) {
  const triggers = [];
  if (killSwitch) {
    triggers.push({ code: 'kill_switch', detail: 'An autonomy kill switch is active' });
  }
  if (!d14Current(evidenceGate)) {
    triggers.push({
      code: 'evidence_expired',
      detail: 'Required canary/D14 evidence is missing or expired',
    });
  }
  const incidents = Number(metrics.incidents || 0);
  if (incidents > 0) {
    triggers.push({
      code: 'rollback_or_incident',
      detail: `${incidents} incident(s) in the evaluation window`,
    });
  }
  const sampleResolved = Number(metrics.sampleResolved || 0);
  const sampleVetoed = Number(metrics.sampleVetoed || 0);
  const vetoRate = rate(sampleVetoed, sampleResolved);
  const vetoLimit = Number(thresholds.sampleVetoRate);
  if (sampleResolved > 0 && Number.isFinite(vetoLimit) && vetoRate > vetoLimit) {
    triggers.push({
      code: 'sample_veto_rate',
      detail: `Sample veto rate ${vetoRate} exceeds threshold ${vetoLimit}`,
    });
  }
  const verifyTotal = Number(metrics.verifyTotal || 0);
  const verifyFailed = Number(metrics.verifyFailed || 0);
  const verifyRate = rate(verifyFailed, verifyTotal);
  const verifyLimit = Number(thresholds.verificationFailureRate);
  if (verifyTotal > 0 && Number.isFinite(verifyLimit) && verifyRate > verifyLimit) {
    triggers.push({
      code: 'verification_failure_rate',
      detail: `Post-merge verification failure rate ${verifyRate} exceeds ${verifyLimit}`,
    });
  }
  const runTotal = Number(metrics.runTotal || 0);
  const runFailed = Number(metrics.runFailed || 0);
  const errorRate = rate(runFailed, runTotal);
  const errorLimit = Number(thresholds.errorRate);
  if (runTotal > 0 && Number.isFinite(errorLimit) && errorRate > errorLimit) {
    triggers.push({
      code: 'error_rate',
      detail: `Harness error rate ${errorRate} exceeds threshold ${errorLimit}`,
    });
  }
  const spend = Number(metrics.spendToday || 0);
  const cap = Number(metrics.dailyCap || 0);
  const budgetLimit = Number(thresholds.budgetUtilization);
  if (cap > 0 && Number.isFinite(budgetLimit)
      && spend / cap > budgetLimit) {
    triggers.push({
      code: 'budget_utilization',
      detail: `Daily budget utilization exceeds threshold ${budgetLimit}`,
    });
  }
  return triggers;
}

function sanitizeAuditMetadata(metadata) {
  const bounded = {};
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    for (const [key, value] of Object.entries(metadata).slice(0, 40)) {
      if (typeof value === 'string') {
        bounded[key] = redactText(value).slice(0, 512);
      } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
        bounded[key] = value;
      } else if (Array.isArray(value)) {
        bounded[key] = value.slice(0, 20).map((item) => (
          typeof item === 'string' ? redactText(item).slice(0, 200) : item
        ));
      } else if (typeof value === 'object') {
        bounded[key] = redactPayload(value).payload;
      }
    }
  }
  return redactPayload(bounded).payload;
}

function normalizeCohort(row, projectIds = []) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    stage: normalizeStage(row.stage),
    percentage: Number(row.percentage),
    rolloutEpoch: Number(row.rollout_epoch ?? row.rolloutEpoch ?? 1),
    position: Number(row.position || 0),
    active: row.active !== false,
    projectIds: projectIds.map(Number),
    createdBy: row.created_by == null ? null : Number(row.created_by),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function normalizePause(row) {
  if (!row) return null;
  return {
    id: row.id,
    scope: row.scope,
    projectId: row.project_id == null ? null : Number(row.project_id),
    cohortId: row.cohort_id || null,
    triggerCode: row.trigger_code,
    reason: row.reason,
    active: row.active === true,
    createdBy: row.created_by == null ? null : Number(row.created_by),
    createdAt: row.created_at || null,
    clearedBy: row.cleared_by == null ? null : Number(row.cleared_by),
    clearedAt: row.cleared_at || null,
  };
}

function validateCohortPayload(payload = {}) {
  const name = String(payload.name || '').trim();
  if (!name || name.length > 100) {
    throw new ValidationError('name is required and must be at most 100 characters');
  }
  const stage = validateStage(payload.stage ?? 'off');
  const projectIdsProvided = payload.projectIds !== undefined;
  if (projectIdsProvided && !Array.isArray(payload.projectIds)) {
    throw new ValidationError('projectIds must be an array');
  }
  // Explicit project lists are membership-only unless a percentage is
  // explicitly supplied. Defaulting an omitted percentage to 100 here would
  // silently allowlist every non-member project in the cohort.
  const percentage = payload.percentage === undefined
    ? (projectIdsProvided ? 0 : 100)
    : Number(payload.percentage);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new ValidationError('percentage must be between 0 and 100');
  }
  const rolloutEpoch = payload.rolloutEpoch === undefined
    ? 1
    : positiveId(payload.rolloutEpoch, 'rolloutEpoch');
  const rawPosition = payload.position === undefined ? 0 : Number(payload.position);
  if (!Number.isInteger(rawPosition) || rawPosition < 0 || rawPosition > 100000) {
    throw new ValidationError('position must be a non-negative integer');
  }
  const active = payload.active === undefined ? true : Boolean(payload.active);
  if (payload.active !== undefined && typeof payload.active !== 'boolean') {
    throw new ValidationError('active must be a boolean');
  }
  const projectIds = [];
  for (const raw of Array.isArray(payload.projectIds) ? payload.projectIds : []) {
    const id = positiveId(raw, 'projectIds');
    if (!projectIds.includes(id)) projectIds.push(id);
  }
  if (projectIds.length > 1000) {
    throw new ValidationError('projectIds may contain at most 1000 entries');
  }
  return { name, stage, percentage, rolloutEpoch, position: rawPosition, active, projectIds };
}

function validatePauseReason(reason) {
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new ValidationError('reason is required and must not be empty');
  }
  const trimmed = reason.trim();
  if (trimmed.length > 1000) {
    throw new ValidationError('reason must be at most 1000 characters');
  }
  return trimmed;
}

class AutonomyRolloutService {
  async recordAudit({
    projectId = null,
    eventType,
    actorType = 'system',
    actorId = null,
    targetType = null,
    targetId = null,
    reason = null,
    metadata = {},
  } = {}, client = pool) {
    if (!eventType) return null;
    const safeReason = reason == null
      ? null
      : redactText(String(reason)).slice(0, 1000);
    try {
      const result = await client.query(
        `INSERT INTO autonomy_audit_events
           (project_id, event_type, actor_type, actor_id,
            target_type, target_id, reason, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         RETURNING id`,
        [
          projectId == null ? null : Number(projectId),
          String(eventType).slice(0, 60),
          actorType == null ? null : String(actorType).slice(0, 16),
          actorId == null ? null : String(actorId),
          targetType == null ? null : String(targetType).slice(0, 32),
          targetId == null ? null : String(targetId),
          safeReason,
          JSON.stringify(sanitizeAuditMetadata(metadata)),
        ]
      );
      return result.rows?.[0] || null;
    } catch (error) {
      logger.warn(`Autonomy audit event write failed: ${error.message}`);
      return null;
    }
  }

  async listCohorts() {
    const [cohortResult, membershipResult] = await Promise.all([
      pool.query(
        `SELECT * FROM autonomy_rollout_cohorts
          ORDER BY position ASC, created_at ASC, name ASC`
      ),
      pool.query(
        `SELECT cohort_id, project_id FROM autonomy_rollout_cohort_projects
          ORDER BY cohort_id, project_id`
      ),
    ]);
    const groups = new Map();
    for (const row of membershipResult.rows || []) {
      const key = String(row.cohort_id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(Number(row.project_id));
    }
    return (cohortResult.rows || []).map((row) => (
      normalizeCohort(row, groups.get(String(row.id)) || [])
    ));
  }

  async upsertCohort(payload = {}, {
    cohortId = null,
    actorType = 'human',
    actorId = null,
    reason = null,
  } = {}) {
    const id = cohortId == null ? null : uuidValue(cohortId, 'cohortId');
    if (!id) {
      const input = validateCohortPayload(payload);
      return transaction(async (client) => {
        const inserted = await client.query(
          `INSERT INTO autonomy_rollout_cohorts
             (name, stage, percentage, rollout_epoch, position, active, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            input.name,
            input.stage,
            input.percentage,
            input.rolloutEpoch,
            input.position,
            input.active,
            actorId,
          ]
        );
        const row = inserted.rows?.[0];
        return this.persistCohortMembership({
          client,
          row,
          projectIds: input.projectIds,
          actorType,
          actorId,
          reason,
          eventType: 'cohort.created',
        });
      });
    }
    return transaction(async (client) => {
      const existingResult = await client.query(
        `SELECT * FROM autonomy_rollout_cohorts WHERE id = $1 FOR UPDATE`,
        [id]
      );
      const existing = existingResult.rows?.[0];
      if (!existing) throw new NotFoundError('Rollout cohort not found');
      const memberships = await client.query(
        `SELECT project_id FROM autonomy_rollout_cohort_projects
          WHERE cohort_id = $1 ORDER BY project_id`,
        [id]
      );
      const existingProjectIds = (memberships.rows || []).map((row) => Number(row.project_id));
      // Partial PUTs preserve omitted fields; an update that omits projectIds
      // keeps existing memberships and cannot silently reset percentage to 100.
      const input = validateCohortPayload({
        name: payload.name,
        stage: payload.stage,
        percentage: payload.percentage !== undefined
          ? payload.percentage
          : Number(existing.percentage),
        rolloutEpoch: payload.rolloutEpoch !== undefined
          ? payload.rolloutEpoch
          : Number(existing.rollout_epoch ?? 1),
        position: payload.position !== undefined
          ? payload.position
          : Number(existing.position ?? 0),
        active: payload.active !== undefined ? payload.active : existing.active === true,
        projectIds: payload.projectIds !== undefined
          ? payload.projectIds
          : existingProjectIds,
      });
      const updated = await client.query(
        `UPDATE autonomy_rollout_cohorts
            SET name = $2, stage = $3, percentage = $4, rollout_epoch = $5,
                position = $6, active = $7, updated_at = NOW()
          WHERE id = $1
        RETURNING *`,
        [
          id,
          input.name,
          input.stage,
          input.percentage,
          input.rolloutEpoch,
          input.position,
          input.active,
        ]
      );
      const row = updated.rows?.[0];
      if (!row) throw new NotFoundError('Rollout cohort not found');
      return this.persistCohortMembership({
        client,
        row,
        projectIds: input.projectIds,
        actorType,
        actorId,
        reason,
        eventType: 'cohort.updated',
      });
    });
  }

  async persistCohortMembership({
    client,
    row,
    projectIds,
    actorType,
    actorId,
    reason,
    eventType,
  }) {
    await client.query(
      'DELETE FROM autonomy_rollout_cohort_projects WHERE cohort_id = $1',
      [row.id]
    );
    for (const projectId of projectIds) {
      await client.query(
        `INSERT INTO autonomy_rollout_cohort_projects
           (cohort_id, project_id, added_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (cohort_id, project_id) DO NOTHING`,
        [row.id, projectId, actorId]
      );
    }
    const cohort = normalizeCohort(row, projectIds);
    await this.recordAudit({
      projectId: null,
      eventType,
      actorType,
      actorId,
      targetType: 'cohort',
      targetId: cohort.id,
      reason,
      metadata: {
        name: cohort.name,
        stage: cohort.stage,
        percentage: cohort.percentage,
        rolloutEpoch: cohort.rolloutEpoch,
        position: cohort.position,
        active: cohort.active,
        projectCount: cohort.projectIds.length,
      },
    }, client);
    return cohort;
  }

  async removeCohort(cohortId, {
    actorType = 'human',
    actorId = null,
    reason = null,
  } = {}) {
    const id = uuidValue(cohortId, 'cohortId');
    return transaction(async (client) => {
      const result = await client.query(
        'DELETE FROM autonomy_rollout_cohorts WHERE id = $1 RETURNING *',
        [id]
      );
      const row = result.rows?.[0];
      if (!row) throw new NotFoundError('Rollout cohort not found');
      await this.recordAudit({
        eventType: 'cohort.removed',
        actorType,
        actorId,
        targetType: 'cohort',
        targetId: id,
        reason,
        metadata: { name: row.name, stage: row.stage },
      }, client);
      return { id, removed: true };
    });
  }

  async listPauses({ activeOnly = true, projectId = null } = {}) {
    const params = [];
    const clauses = [];
    if (activeOnly) clauses.push('active = TRUE');
    if (projectId != null) {
      params.push(positiveId(projectId, 'projectId'));
      clauses.push(`project_id = $${params.length}`);
    }
    const result = await pool.query(
      `SELECT * FROM autonomy_rollout_pauses
       ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id DESC
       LIMIT 200`,
      params
    );
    return (result.rows || []).map(normalizePause);
  }

  async insertPauseIfMissing({
    scope,
    projectId = null,
    cohortId = null,
    triggerCode,
    reason,
    createdBy = null,
  }, client = pool) {
    if (!['global', 'cohort', 'project'].includes(scope)) {
      throw new ValidationError('pause scope must be global, cohort or project');
    }
    if (scope === 'project') positiveId(projectId, 'projectId');
    if (scope === 'cohort') {
      if (!cohortId) throw new ValidationError('cohortId is required');
      uuidValue(cohortId, 'cohortId');
    }
    const safeReason = validatePauseReason(reason);
    const safeCode = String(triggerCode || 'manual').slice(0, 64);
    const inserted = await client.query(
      `INSERT INTO autonomy_rollout_pauses
         (scope, project_id, cohort_id, trigger_code, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        scope,
        scope === 'project' ? Number(projectId) : null,
        scope === 'cohort' ? cohortId : null,
        safeCode,
        safeReason,
        createdBy,
      ]
    );
    if (inserted.rows?.[0]) {
      return { pause: normalizePause(inserted.rows[0]), created: true };
    }
    const existing = await client.query(
      `SELECT * FROM autonomy_rollout_pauses
        WHERE active = TRUE AND scope = $1
          AND ($1 = 'global'
               OR ($1 = 'project' AND project_id = $2)
               OR ($1 = 'cohort' AND cohort_id = $3))
        LIMIT 1`,
      [scope, scope === 'project' ? Number(projectId) : null,
        scope === 'cohort' ? cohortId : null]
    );
    return { pause: normalizePause(existing.rows?.[0] || null), created: false };
  }

  async createManualPause({
    scope,
    projectId = null,
    cohortId = null,
    reason,
    triggerCode = 'manual',
    actorType = 'human',
    actorId = null,
  } = {}) {
    const result = await this.insertPauseIfMissing({
      scope,
      projectId,
      cohortId,
      triggerCode,
      reason,
      createdBy: actorId,
    });
    if (result.created) {
      await this.recordAudit({
        projectId: scope === 'project' ? Number(projectId) : null,
        eventType: 'rollout.paused',
        actorType,
        actorId,
        targetType: scope,
        targetId: scope === 'cohort' ? cohortId : (scope === 'project' ? projectId : 'global'),
        reason: result.pause.reason,
        metadata: { trigger_code: result.pause.triggerCode, scope },
      });
    }
    return result;
  }

  async resumePause(pauseId, {
    actorType = 'human',
    actorId = null,
    reason = null,
  } = {}) {
    uuidValue(pauseId, 'pauseId');
    const existing = await pool.query(
      'SELECT * FROM autonomy_rollout_pauses WHERE id = $1',
      [pauseId]
    );
    const row = existing.rows?.[0];
    if (!row) throw new NotFoundError('Rollout pause not found');
    const normalized = normalizePause(row);
    if (!normalized.active) return normalized;
    // Resuming requires fresh fg-139/D14 evidence; a global/cohort pause uses
    // platform-wide evidence, a project pause uses that project's evidence.
    const evidence = await CanaryEvidenceService.requireComplete(
      normalized.scope === 'project' ? normalized.projectId : null
    );
    if (!d14Current(evidence)) {
      const error = new ConflictError('Required D14 shadow-smoke evidence is missing or disabled');
      error.code = 'CANARY_EVIDENCE_MISSING';
      error.details = { missing: ['shadow_smoke'] };
      throw error;
    }
    const updated = await pool.query(
      `UPDATE autonomy_rollout_pauses
          SET active = FALSE, cleared_by = $2, cleared_at = NOW()
        WHERE id = $1 AND active = TRUE
      RETURNING *`,
      [pauseId, actorId]
    );
    if (!updated.rows?.[0]) {
      const latest = await pool.query(
        'SELECT * FROM autonomy_rollout_pauses WHERE id = $1',
        [pauseId]
      );
      return normalizePause(latest.rows?.[0] || row);
    }
    const pause = normalizePause(updated.rows[0]);
    await this.recordAudit({
      projectId: pause.projectId,
      eventType: 'rollout.resumed',
      actorType,
      actorId,
      targetType: pause.scope,
      targetId: pause.id,
      reason: reason || 'super-admin resumed rollout pause',
      metadata: { trigger_code: pause.triggerCode },
    });
    return pause;
  }

  async projectIsPaused(projectId, cohortIds = []) {
    const id = positiveId(projectId, 'projectId');
    const result = await pool.query(
      `SELECT 1 FROM autonomy_rollout_pauses
        WHERE active = TRUE
          AND (scope = 'global'
               OR (scope = 'project' AND project_id = $1)
               OR (scope = 'cohort' AND cohort_id = ANY($2::uuid[])))
        LIMIT 1`,
      [id, Array.isArray(cohortIds) ? cohortIds : []]
    );
    return result.rows.length > 0;
  }

  async isProjectCohortAllowlisted(projectId, globalStage = 'off') {
    const id = positiveId(projectId, 'projectId');
    const [cohortsResult, membershipResult] = await Promise.all([
      pool.query(
        `SELECT * FROM autonomy_rollout_cohorts
          WHERE active = TRUE
          ORDER BY position ASC, created_at ASC, name ASC`
      ),
      pool.query(
        'SELECT cohort_id FROM autonomy_rollout_cohort_projects WHERE project_id = $1',
        [id]
      ),
    ]);
    const memberships = new Map();
    for (const row of membershipResult.rows || []) {
      memberships.set(String(row.cohort_id), [id]);
    }
    const matched = selectCohortForProject(
      cohortsResult.rows || [],
      memberships,
      id,
      { salt: process.env.AUTONOMY_COHORT_SALT || '' }
    );
    if (!matched) {
      return { allowlisted: false, cohort: null, stage: normalizeStage(globalStage) };
    }
    const stage = effectiveStage(globalStage, matched);
    return {
      allowlisted: matched.stage !== 'off',
      cohort: normalizeCohort(matched, [id]),
      stage,
    };
  }

  async loadTriggerMetrics(projectId, now = new Date()) {
    const windowDays = Math.max(1, Math.min(90, Number(process.env.AUTONOMY_PAUSE_WINDOW_DAYS) || DEFAULT_WINDOW_DAYS));
    const from = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
    const result = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM merge_incidents i
           WHERE i.project_id = $1 AND i.opened_at >= $2 AND i.opened_at <= $3) AS incidents,
         (SELECT count(*)::int FROM merge_incidents i
           WHERE i.project_id = $1 AND i.opened_at >= $2 AND i.opened_at <= $3
             AND i.status IN ('rollback_requested', 'rolled_back')) AS rollbacks,
         (SELECT count(*)::int FROM autonomy_sample_reviews s
           WHERE s.project_id = $1
             AND s.status IN ('confirmed', 'vetoed')
             AND COALESCE(s.reviewed_at, s.selected_at) >= $2) AS sample_resolved,
         (SELECT count(*)::int FROM autonomy_sample_reviews s
           WHERE s.project_id = $1
             AND s.status = 'vetoed'
             AND COALESCE(s.reviewed_at, s.selected_at) >= $2) AS sample_vetoed,
         (SELECT count(*)::int FROM merge_verifications v
           WHERE v.project_id = $1
             AND COALESCE(v.verified_at, v.created_at) >= $2
             AND COALESCE(v.verified_at, v.created_at) <= $3
             AND v.status IN ('passed', 'failed', 'timeout')) AS verify_total,
         (SELECT count(*)::int FROM merge_verifications v
           WHERE v.project_id = $1
             AND COALESCE(v.verified_at, v.created_at) >= $2
             AND COALESCE(v.verified_at, v.created_at) <= $3
             AND v.status IN ('failed', 'timeout')) AS verify_failed,
         (SELECT count(*)::int FROM harness_runs r
           JOIN tickets t ON t.id = r.ticket_id
           WHERE t.project_id = $1
             AND COALESCE(r.finished_at, r.started_at) >= $2
             AND COALESCE(r.finished_at, r.started_at) <= $3
             AND r.status IN ('succeeded', 'failed', 'dead_letter', 'budget_exceeded')) AS run_total,
         (SELECT count(*)::int FROM harness_runs r
           JOIN tickets t ON t.id = r.ticket_id
           WHERE t.project_id = $1
             AND COALESCE(r.finished_at, r.started_at) >= $2
             AND COALESCE(r.finished_at, r.started_at) <= $3
             AND r.status IN ('failed', 'dead_letter', 'budget_exceeded')) AS run_failed,
         (SELECT COALESCE(SUM(hu.cost_usd), 0)
            FROM harness_usage hu
           WHERE hu.project_id = $1
             AND hu.created_at >= date_trunc('day', $3::timestamptz)) AS spend_today,
         (SELECT daily_cost_usd FROM harness_budget_policies
           WHERE project_id = $1 AND scope = 'project' LIMIT 1) AS daily_cap`,
      [projectId, from, now]
    );
    const row = result.rows?.[0] || {};
    return {
      incidents: Number(row.incidents || 0),
      rollbacks: Number(row.rollbacks || 0),
      sampleResolved: Number(row.sample_resolved || 0),
      sampleVetoed: Number(row.sample_vetoed || 0),
      verifyTotal: Number(row.verify_total || 0),
      verifyFailed: Number(row.verify_failed || 0),
      runTotal: Number(row.run_total || 0),
      runFailed: Number(row.run_failed || 0),
      spendToday: Number(row.spend_today || 0),
      dailyCap: Number(row.daily_cap || 0),
    };
  }

  /**
   * Evaluate effective rollout state and pause triggers. Callers can pass the
   * fg-139 values they already loaded (canaryState) to avoid duplicate reads;
   * when recordPause is true a triggered pause is persisted + audited.
   */
  async evaluateProject(projectId, {
    globalControl = null,
    explicitAllowlisted = null,
    evidenceGate = null,
    projectKillSwitch = null,
    policy = null,
    template = null,
    recordPause = false,
    now = new Date(),
    actorType = 'system',
    actorId = null,
  } = {}) {
    const id = positiveId(projectId, 'projectId');
    let control = globalControl;
    if (!control) {
      const policyService = require('./AutonomyPolicyService');
      control = await policyService.getGlobalControl();
    }
    const [explicit, evidence, projectPolicyResult] = await Promise.all([
      explicitAllowlisted == null
        ? pool.query('SELECT 1 FROM autonomy_canary_projects WHERE project_id = $1 LIMIT 1', [id])
          .then((result) => result.rows.length > 0)
        : Promise.resolve(Boolean(explicitAllowlisted)),
      evidenceGate == null ? CanaryEvidenceService.gate(id) : Promise.resolve(evidenceGate),
      policy == null
        ? pool.query(
          'SELECT policy_template, sample_rate, kill_switch FROM project_autonomy_policies WHERE project_id = $1',
          [id]
        )
        : Promise.resolve({ rows: [policy] }),
    ]);
    const projectPolicy = policy || projectPolicyResult.rows?.[0] || {};
    const projectKill = projectKillSwitch == null
      ? Boolean(projectPolicy.kill_switch)
      : Boolean(projectKillSwitch);
    const resolvedTemplate = template
      || AutonomyRiskService.effectiveTemplateFromPolicy(projectPolicy).template;
    const salt = process.env.AUTONOMY_COHORT_SALT || '';
    const [cohortsResult, membershipResult] = await Promise.all([
      pool.query(
        `SELECT * FROM autonomy_rollout_cohorts
          WHERE active = TRUE
          ORDER BY position ASC, created_at ASC, name ASC`
      ),
      pool.query(
        'SELECT cohort_id FROM autonomy_rollout_cohort_projects WHERE project_id = $1',
        [id]
      ),
    ]);
    const memberships = new Map();
    for (const row of membershipResult.rows || []) {
      memberships.set(String(row.cohort_id), [id]);
    }
    const matchedCohort = selectCohortForProject(
      cohortsResult.rows || [],
      memberships,
      id,
      { salt }
    );
    const stage = effectiveStage(control.rolloutStage, matchedCohort);
    const cohortAllows = Boolean(matchedCohort && matchedCohort.stage !== 'off');
    const allowlisted = explicit || cohortAllows;
    const cohortIds = matchedCohort ? [matchedCohort.id] : [];
    const [pausesResult, metrics] = await Promise.all([
      pool.query(
        `SELECT * FROM autonomy_rollout_pauses
          WHERE active = TRUE
            AND (scope = 'global'
                 OR (scope = 'project' AND project_id = $1)
                 OR (scope = 'cohort' AND cohort_id = ANY($2::uuid[])))
          ORDER BY created_at DESC, id DESC`,
        [id, cohortIds]
      ),
      this.loadTriggerMetrics(id, now),
    ]);
    const activePauses = (pausesResult.rows || []).map(normalizePause);
    const controlKill = Boolean(control.envKillSwitch || control.killSwitch);
    const killSwitch = controlKill || projectKill;
    const triggers = deriveTriggerReasons({
      metrics,
      thresholds: resolvedTemplate.pauseThresholds,
      evidenceGate: evidence,
      killSwitch,
    });
    let persistedPause = null;
    if (recordPause) {
      const nonKillTriggers = triggers.filter((trigger) => trigger.code !== 'kill_switch');
      const triggerCodes = nonKillTriggers.map((trigger) => trigger.code);
      if (triggerCodes.length > 0) {
        const inserted = await this.insertPauseIfMissing({
          scope: 'project',
          projectId: id,
          triggerCode: triggerCodes.join(',').slice(0, 64),
          reason: nonKillTriggers
            .map((trigger) => trigger.detail).join('; ').slice(0, 1000),
          createdBy: actorId,
        });
        if (inserted.created) {
          persistedPause = inserted.pause;
          activePauses.unshift(inserted.pause);
          await this.recordAudit({
            projectId: id,
            eventType: 'rollout.paused',
            actorType,
            actorId,
            targetType: 'project',
            targetId: id,
            reason: inserted.pause.reason,
            metadata: {
              trigger_codes: triggerCodes,
              cohort_id: matchedCohort ? matchedCohort.id : null,
            },
          });
        }
      }
    }
    const paused = activePauses.length > 0 || triggers.length > 0;
    const evidenceOk = evidence && evidence.ok === true;
    const d14Ok = d14Current(evidence);
    const stageRank = STAGE_RANK[normalizeStage(stage)];
    const keysAllowed = {
      auto_approve: allowlisted && evidenceOk && stageRank >= STAGE_RANK.auto_approve,
      auto_merge_low_risk: allowlisted && evidenceOk && stageRank >= STAGE_RANK.low_risk,
    };
    const allowed = {
      auto_approve: keysAllowed.auto_approve && !killSwitch && !paused,
      auto_merge_low_risk: keysAllowed.auto_merge_low_risk && !killSwitch && !paused,
    };
    const pauseReasons = [
      ...activePauses.map((pause) => ({
        source: 'pause',
        id: pause.id,
        scope: pause.scope,
        triggerCode: pause.triggerCode,
        reason: pause.reason,
      })),
      ...triggers.map((trigger) => ({
        source: 'trigger',
        code: trigger.code,
        detail: trigger.detail,
      })),
    ];
    return {
      projectId: id,
      rolloutStage: stage,
      globalStage: normalizeStage(control.rolloutStage),
      allowlisted,
      explicitAllowlisted: explicit,
      cohort: matchedCohort ? normalizeCohort(matchedCohort, [id]) : null,
      evidence: evidence?.evidence || {},
      missingEvidence: evidence?.missing || [],
      evidenceOk,
      d14Ready: d14Ok,
      killSwitch,
      paused,
      persistedPause,
      pauseReasons,
      triggers,
      thresholds: resolvedTemplate.pauseThresholds,
      template: resolvedTemplate.name,
      keysAllowed,
      allowed,
    };
  }

  async evaluateAllProjects({
    limit = DEFAULT_SWEEP_LIMIT,
    recordPause = true,
    now = new Date(),
    actorType = 'system',
    actorId = null,
  } = {}) {
    const boundedLimit = Math.min(
      MAX_SWEEP_LIMIT,
      Math.max(1, Number(limit) || DEFAULT_SWEEP_LIMIT)
    );
    const result = await pool.query(
      `SELECT DISTINCT p.id
         FROM projects p
         LEFT JOIN project_autonomy_policies pol ON pol.project_id = p.id
         LEFT JOIN autonomy_canary_projects cp ON cp.project_id = p.id
         LEFT JOIN autonomy_rollout_cohort_projects ccp ON ccp.project_id = p.id
         LEFT JOIN autonomy_rollout_pauses pa
           ON pa.project_id = p.id AND pa.active = TRUE
        WHERE p.deleted_at IS NULL
          AND (pol.mode IN ('auto_approve', 'auto_merge_low_risk')
               OR cp.project_id IS NOT NULL
               OR ccp.project_id IS NOT NULL)
        ORDER BY p.id
        LIMIT $1`,
      [boundedLimit]
    );
    const summary = { evaluated: 0, paused: 0, errors: 0, projects: [] };
    for (const row of result.rows || []) {
      const projectId = Number(row.id);
      try {
        const state = await this.evaluateProject(projectId, {
          recordPause,
          now,
          actorType,
          actorId,
        });
        summary.evaluated += 1;
        if (state.paused) summary.paused += 1;
        summary.projects.push({
          projectId,
          paused: state.paused,
          triggers: state.triggers.map((trigger) => trigger.code),
        });
      } catch (error) {
        summary.errors += 1;
        logger.warn(`Autonomy rollout evaluation failed for project ${projectId}: ${error.message}`);
      }
    }
    return summary;
  }

  startSweep() {
    const raw = Number(process.env.AUTONOMY_ROLLOUT_SWEEP_INTERVAL_SECONDS);
    const seconds = Number.isFinite(raw) && raw > 0 ? Math.max(30, Math.min(86_400, raw)) : 300;
    const interval = setInterval(() => {
      this.evaluateAllProjects({ recordPause: true }).catch((error) => {
        logger.error(`Autonomy rollout sweep failed: ${error.message}`);
      });
    }, seconds * 1000);
    if (typeof interval.unref === 'function') interval.unref();
    return interval;
  }
}

const instance = new AutonomyRolloutService();
module.exports = instance;
module.exports.AutonomyRolloutService = AutonomyRolloutService;
module.exports.STAGES = STAGES;
module.exports.STAGE_RANK = STAGE_RANK;
module.exports.MODE_REQUIRED_STAGE = MODE_REQUIRED_STAGE;
module.exports.cohortBucket = cohortBucket;
module.exports.isProjectInCohort = isProjectInCohort;
module.exports.selectCohortForProject = selectCohortForProject;
module.exports.effectiveStage = effectiveStage;
module.exports.d14Current = d14Current;
module.exports.deriveTriggerReasons = deriveTriggerReasons;
module.exports.validateCohortPayload = validateCohortPayload;
module.exports.normalizeCohort = normalizeCohort;
module.exports.normalizePause = normalizePause;
module.exports.sanitizeAuditMetadata = sanitizeAuditMetadata;
