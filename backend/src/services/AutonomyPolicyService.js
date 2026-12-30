const { pool, transaction } = require('../db');
const { ConflictError, NotFoundError, ValidationError } = require('../errors/HttpError');
const CanaryEvidenceService = require('./CanaryEvidenceService');
const AutonomyRiskService = require('./AutonomyRiskService');
const AutonomyRolloutService = require('./AutonomyRolloutService');

/**
 * fg-52 core: per-project autonomy policy, fixed security baseline and the
 * append-only policy-change audit.
 *
 * The first delivery enables `off` and `shadow` only. `auto_approve` and
 * `auto_merge_low_risk` stay rejected until D9 (canary/non-shadow rollout) and
 * the fg-36 queue/revert gates are resolved.
 */

const MODES = Object.freeze(['off', 'auto_approve', 'shadow', 'auto_merge_low_risk']);
const CANARY_MODES = Object.freeze(['auto_approve', 'auto_merge_low_risk']);
const ROLLOUT_STAGES = Object.freeze(['off', 'auto_approve', 'low_risk']);
const STAGE_RANK = Object.freeze({ off: 0, auto_approve: 1, low_risk: 2 });
const DEFAULT_MODE = 'off';
const DEFAULT_ROLLOUT_STAGE = 'off';
const DEFAULT_POLICY = Object.freeze({
  mode: DEFAULT_MODE,
  maxEffort: 30,
  maxRisk: 20,
  minConfidence: 0.80,
  additionalDenyPaths: [],
  additionalRequiredGates: [],
  maxReviewRounds: 3,
  maxAutoMergesPerDay: 5,
  requireTests: true,
  maxFiles: 10,
  maxChangedLines: 400,
  killSwitch: false,
  policyTemplate: AutonomyRiskService.DEFAULT_TEMPLATE,
  templateEnabled: false,
  sampleRate: null,
});

const BASELINE = Object.freeze([
  {
    category: 'auth',
    patterns: [
      /^backend\/src\/auth\.js$/,
      /^backend\/src\/api\/routes\.js$/,
      /^backend\/src\/middleware\/auth\.js$/,
      /^backend\/src\/api\/permissions\.js$/,
      /^backend\/src\/middleware\/permissions\.js$/,
      /^backend\/src\/services\/PermissionService\.js$/,
      /^backend\/src\/validators\/auth\.js$/,
      /^backend\/src\/providers\/github\/auth\.js$/,
      /(^|\/)auth\//,
      /(^|\/)permissions\//,
    ],
  },
  {
    category: 'billing',
    patterns: [
      /^backend\/src\/api\/billing\.js$/,
      /^backend\/src\/services\/BillingService\.js$/,
      /(^|\/)billing\//,
    ],
  },
  {
    category: 'migrations',
    patterns: [/^backend\/src\/migrations\//, /(^|\/)migrations\//],
  },
  {
    category: 'secrets',
    patterns: [/(^|\/)secrets\//, /(^|\/)\.env(\.|$)/, /credential/i, /secret/i],
  },
  {
    category: 'deploy',
    patterns: [
      /(^|\/)Jenkinsfile$/,
      /(^|\/)docker-compose[^/]*\.ya?ml$/i,
      /(^|\/)Dockerfile[^/]*$/i,
      /^\.github\/workflows\//,
      /^deploy\//,
      /^infra\//,
    ],
  },
  {
    category: 'dependency',
    patterns: [
      /(^|\/)package\.json$/,
      /(^|\/)package-lock\.json$/,
      /(^|\/)pom\.xml$/,
      /(^|\/)pnpm-lock\.ya?ml$/,
      /(^|\/)yarn\.lock$/,
    ],
  },
]);

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function intInRange(value, field, min, max, fallback) {
  if (value == null) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${field} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function confidenceValue(value, fallback) {
  if (value == null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new ValidationError('minConfidence must be between 0 and 1');
  }
  return Math.round(parsed * 100) / 100;
}

function boolValue(value, fallback, field) {
  if (value == null) return fallback;
  if (typeof value !== 'boolean') {
    throw new ValidationError(`${field} must be a boolean`);
  }
  return value;
}

function stringList(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new ValidationError(`${field} must be an array of paths`);
  }
  const seen = new Set();
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ValidationError(`${field}[${index}] must be a non-empty path`);
    }
    const text = item.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (text.length > 1024) {
      throw new ValidationError(`${field}[${index}] exceeds 1024 characters`);
    }
    return text;
  }).filter((item) => {
    if (seen.has(item)) return false;
    seen.add(item);
    return true;
  });
}

function gateList(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new ValidationError(`${field} must be an array of check names`);
  }
  if (value.length > 100) {
    throw new ValidationError(`${field} may contain at most 100 gates`);
  }
  const seen = new Set();
  const result = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ValidationError(`${field}[${index}] must be a non-empty check name`);
    }
    const name = item.trim();
    if (name.length > 200) {
      throw new ValidationError(`${field}[${index}] exceeds 200 characters`);
    }
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

function modeValue(value, fallback = DEFAULT_MODE) {
  const mode = value == null ? fallback : String(value).trim().toLowerCase();
  if (!MODES.includes(mode)) {
    throw new ValidationError(`mode must be one of: ${MODES.join(', ')}`);
  }
  return mode;
}

function stageValue(value, fallback = DEFAULT_ROLLOUT_STAGE) {
  const stage = value == null ? fallback : String(value).trim().toLowerCase();
  if (!ROLLOUT_STAGES.includes(stage)) {
    throw new ValidationError(`rolloutStage must be one of: ${ROLLOUT_STAGES.join(', ')}`);
  }
  return stage;
}

function normalizeStage(value) {
  return ROLLOUT_STAGES.includes(value) ? value : DEFAULT_ROLLOUT_STAGE;
}

function canaryNotEnabled(mode, reason, details = {}) {
  const error = new ConflictError(reason);
  error.code = 'CANARY_NOT_ENABLED';
  error.details = { mode, ...details };
  return error;
}

async function isCanaryProject(projectId) {
  const id = positiveId(projectId, 'projectId');
  const { rows } = await pool.query(
    'SELECT 1 FROM autonomy_canary_projects WHERE project_id = $1',
    [id]
  );
  return rows.length > 0;
}

async function assertCanaryMode(projectId, mode) {
  const id = positiveId(projectId, 'projectId');
  const control = await getGlobalControl();
  const required = mode === 'auto_merge_low_risk'
    ? STAGE_RANK.low_risk
    : STAGE_RANK.auto_approve;
  const globalStage = normalizeStage(control.rolloutStage);
  if (STAGE_RANK[globalStage] < required) {
    throw canaryNotEnabled(
      mode,
      `rollout stage '${globalStage}' does not permit '${mode}'`,
      { rolloutStage: globalStage }
    );
  }
  const explicitCanary = await isCanaryProject(id);
  const cohortState = await AutonomyRolloutService.isProjectCohortAllowlisted(id, globalStage);
  if (!explicitCanary && !cohortState.allowlisted) {
    throw canaryNotEnabled(
      mode,
      'the project is not on the canary allowlist or an active rollout cohort',
      { projectId: Number(id) }
    );
  }
  if (STAGE_RANK[normalizeStage(cohortState.stage || globalStage)] < required) {
    throw canaryNotEnabled(
      mode,
      `cohort stage '${cohortState.stage}' does not permit '${mode}'`,
      { rolloutStage: cohortState.stage }
    );
  }
  const cohortIds = cohortState.cohort ? [cohortState.cohort.id] : [];
  if (await AutonomyRolloutService.projectIsPaused(id, cohortIds)) {
    const error = new ConflictError('Autonomy rollout is paused');
    error.code = 'ROLLOUT_PAUSED';
    error.details = { projectId: Number(id), mode };
    throw error;
  }
  await CanaryEvidenceService.requireComplete(id);
}

function normalizePath(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function normalizePolicy(row) {
  if (!row) {
    return {
      projectId: null,
      ...DEFAULT_POLICY,
      additionalDenyPaths: [],
      additionalRequiredGates: [],
    };
  }
  let policyTemplate = DEFAULT_POLICY.policyTemplate;
  try {
    policyTemplate = AutonomyRiskService.templateName(
      row.policy_template ?? row.policyTemplate ?? DEFAULT_POLICY.policyTemplate
    );
  } catch {
    policyTemplate = DEFAULT_POLICY.policyTemplate;
  }
  const rawSampleRate = row.sample_rate ?? row.sampleRate;
  const sampleRate = rawSampleRate === null || rawSampleRate === undefined
    || rawSampleRate === ''
    ? null
    : Number(rawSampleRate);
  return {
    projectId: Number(row.project_id),
    mode: row.mode,
    maxEffort: Number(row.max_effort),
    maxRisk: Number(row.max_risk),
    minConfidence: Number(row.min_confidence),
    additionalDenyPaths: row.additional_deny_paths || [],
    additionalRequiredGates: row.additional_required_gates || [],
    maxReviewRounds: Number(row.max_review_rounds),
    maxAutoMergesPerDay: Number(row.max_auto_merges_per_day),
    requireTests: row.require_tests,
    maxFiles: Number(row.max_files),
    maxChangedLines: Number(row.max_changed_lines),
    killSwitch: row.kill_switch,
    policyTemplate,
    templateEnabled: row.template_enabled === true || row.templateEnabled === true,
    sampleRate: Number.isFinite(sampleRate) ? sampleRate : null,
    updatedBy: row.updated_by == null ? null : Number(row.updated_by),
    updatedAt: row.updated_at,
  };
}

function mergePolicy(current, patch = {}) {
  if (patch == null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ValidationError('policy must be an object');
  }
  const next = {
    mode: modeValue(patch.mode, current.mode),
    maxEffort: intInRange(patch.maxEffort, 'maxEffort', 0, 100, current.maxEffort),
    maxRisk: intInRange(patch.maxRisk, 'maxRisk', 0, 100, current.maxRisk),
    minConfidence: confidenceValue(patch.minConfidence, current.minConfidence),
    additionalDenyPaths: patch.additionalDenyPaths === undefined
      ? current.additionalDenyPaths
      : stringList(patch.additionalDenyPaths, 'additionalDenyPaths'),
    additionalRequiredGates: patch.additionalRequiredGates === undefined
      ? current.additionalRequiredGates
      : gateList(patch.additionalRequiredGates, 'additionalRequiredGates'),
    maxReviewRounds: intInRange(
      patch.maxReviewRounds, 'maxReviewRounds', 0, 20, current.maxReviewRounds),
    maxAutoMergesPerDay: intInRange(
      patch.maxAutoMergesPerDay, 'maxAutoMergesPerDay', 0, 1000, current.maxAutoMergesPerDay),
    requireTests: boolValue(patch.requireTests, current.requireTests, 'requireTests'),
    maxFiles: intInRange(patch.maxFiles, 'maxFiles', 1, 1000, current.maxFiles),
    maxChangedLines: intInRange(
      patch.maxChangedLines, 'maxChangedLines', 1, 100000, current.maxChangedLines),
    killSwitch: boolValue(patch.killSwitch, current.killSwitch, 'killSwitch'),
    policyTemplate: patch.policyTemplate === undefined
      ? (current.policyTemplate || AutonomyRiskService.DEFAULT_TEMPLATE)
      : AutonomyRiskService.templateName(patch.policyTemplate),
    templateEnabled: boolValue(
      patch.templateEnabled, Boolean(current.templateEnabled), 'templateEnabled'),
    sampleRate: patch.sampleRate === undefined
      ? (current.sampleRate == null ? null : current.sampleRate)
      : (patch.sampleRate === null || patch.sampleRate === ''
        ? null
        : Number(patch.sampleRate)),
  };
  if (next.sampleRate !== null
      && (!Number.isFinite(next.sampleRate) || next.sampleRate < 0 || next.sampleRate > 100)) {
    throw new ValidationError('sampleRate must be between 0 and 100 or null');
  }
  return next;
}

function envKillSwitch() {
  const raw = process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
  if (raw == null || raw === '') return true;
  const value = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return true;
}

function matchesPattern(path, pattern) {
  if (pattern instanceof RegExp) return pattern.test(path);
  const text = normalizePath(pattern);
  if (text.includes('*')) {
    const regex = new RegExp(`^${text
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*')}$`);
    return regex.test(path);
  }
  return path === text || path.startsWith(`${text.replace(/\/$/, '')}/`);
}

function baselineHits(paths) {
  const hits = [];
  for (const raw of Array.isArray(paths) ? paths : []) {
    const path = normalizePath(raw);
    if (!path) continue;
    for (const rule of BASELINE) {
      if (rule.patterns.some((pattern) => matchesPattern(path, pattern))) {
        hits.push({ path, category: rule.category, source: 'baseline' });
        break;
      }
    }
  }
  return hits;
}

function projectHits(paths, additionalDenyPaths) {
  const hits = [];
  const list = Array.isArray(additionalDenyPaths) ? additionalDenyPaths : [];
  for (const raw of Array.isArray(paths) ? paths : []) {
    const path = normalizePath(raw);
    if (!path) continue;
    if (list.some((pattern) => matchesPattern(path, pattern))) {
      hits.push({ path, category: 'project_deny', source: 'project' });
    }
  }
  return hits;
}

function classifyPaths(paths, additionalDenyPaths = []) {
  return [...baselineHits(paths), ...projectHits(paths, additionalDenyPaths)];
}

async function loadProject(projectId, db = pool) {
  const id = positiveId(projectId, 'projectId');
  const { rows } = await db.query(
    'SELECT id, name FROM projects WHERE id = $1',
    [id]
  );
  if (!rows[0]) throw new NotFoundError('Project not found');
  return rows[0];
}

async function getProjectPolicy(projectId) {
  const project = await loadProject(projectId);
  const { rows } = await pool.query(
    'SELECT * FROM project_autonomy_policies WHERE project_id = $1',
    [project.id]
  );
  return { ...normalizePolicy(rows[0]), projectId: project.id, projectName: project.name };
}

async function recordPolicyChange(client, {
  scope,
  projectId,
  projectName,
  actorType = 'system',
  actorId = null,
  previousPolicy,
  newPolicy,
  reason = null,
}) {
  await client.query(
    `INSERT INTO autonomy_policy_changes
       (scope, project_id, project_name, actor_type, actor_id,
        previous_policy, new_policy, reason)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
    [
      scope,
      projectId,
      projectName,
      actorType,
      actorId == null ? null : String(actorId),
      previousPolicy == null ? null : JSON.stringify(previousPolicy),
      JSON.stringify(newPolicy),
      reason,
    ]
  );
}

async function updateProjectPolicy(projectId, patch = {}, {
  actorType = 'human',
  actorId = null,
  reason = null,
} = {}) {
  const id = positiveId(projectId, 'projectId');
  if (patch && patch.mode !== undefined && CANARY_MODES.includes(String(patch.mode).toLowerCase())) {
    await assertCanaryMode(id, String(patch.mode).toLowerCase());
  }
  return transaction(async (client) => {
    const projectResult = await client.query(
      'SELECT id, name FROM projects WHERE id = $1 FOR UPDATE',
      [id]
    );
    const project = projectResult.rows[0];
    if (!project) throw new NotFoundError('Project not found');

    const currentResult = await client.query(
      'SELECT * FROM project_autonomy_policies WHERE project_id = $1 FOR UPDATE',
      [id]
    );
    const current = normalizePolicy(currentResult.rows[0]);
    const next = mergePolicy(current, patch);
    const { rows } = await client.query(
      `INSERT INTO project_autonomy_policies
         (project_id, mode, max_effort, max_risk, min_confidence,
          additional_deny_paths, additional_required_gates, max_review_rounds,
          max_auto_merges_per_day, require_tests, max_files, max_changed_lines,
          kill_switch, updated_by, updated_at, policy_template, template_enabled, sample_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW(),
               $15, $16, $17)
       ON CONFLICT (project_id) DO UPDATE SET
         mode = EXCLUDED.mode,
         max_effort = EXCLUDED.max_effort,
         max_risk = EXCLUDED.max_risk,
         min_confidence = EXCLUDED.min_confidence,
         additional_deny_paths = EXCLUDED.additional_deny_paths,
         additional_required_gates = EXCLUDED.additional_required_gates,
         max_review_rounds = EXCLUDED.max_review_rounds,
         max_auto_merges_per_day = EXCLUDED.max_auto_merges_per_day,
         require_tests = EXCLUDED.require_tests,
         max_files = EXCLUDED.max_files,
         max_changed_lines = EXCLUDED.max_changed_lines,
         kill_switch = EXCLUDED.kill_switch,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW(),
         policy_template = EXCLUDED.policy_template,
         template_enabled = EXCLUDED.template_enabled,
         sample_rate = EXCLUDED.sample_rate
       RETURNING *`,
      [
        id,
        next.mode,
        next.maxEffort,
        next.maxRisk,
        next.minConfidence,
        next.additionalDenyPaths,
        next.additionalRequiredGates,
        next.maxReviewRounds,
        next.maxAutoMergesPerDay,
        next.requireTests,
        next.maxFiles,
        next.maxChangedLines,
        next.killSwitch,
        actorId,
        next.policyTemplate,
        next.templateEnabled,
        next.sampleRate,
      ]
    );
    await recordPolicyChange(client, {
      scope: 'project',
      projectId: id,
      projectName: project.name,
      actorType,
      actorId,
      previousPolicy: current,
      newPolicy: next,
      reason,
    });
    return { ...normalizePolicy(rows[0]), projectName: project.name };
  });
}

async function getGlobalControl() {
  const { rows } = await pool.query(
    'SELECT * FROM autonomy_global_control WHERE id = TRUE'
  );
  return {
    killSwitch: rows[0] ? rows[0].kill_switch : envKillSwitch(),
    envKillSwitch: envKillSwitch(),
    rolloutStage: normalizeStage(rows[0]?.rollout_stage),
    updatedBy: rows[0]?.updated_by == null ? null : Number(rows[0].updated_by),
    updatedAt: rows[0]?.updated_at || null,
  };
}

async function updateGlobalControl(patch = {}, {
  actorType = 'human',
  actorId = null,
  reason = null,
} = {}) {
  return transaction(async (client) => {
    const current = (await client.query(
      'SELECT * FROM autonomy_global_control WHERE id = TRUE FOR UPDATE'
    )).rows[0];
    if (!current) throw new NotFoundError('Global autonomy control not found');
    const killSwitch = boolValue(patch.killSwitch, current.kill_switch, 'killSwitch');
    const currentStage = normalizeStage(current.rollout_stage);
    const rolloutStage = stageValue(patch.rolloutStage, currentStage);
    if (STAGE_RANK[rolloutStage] > STAGE_RANK[currentStage]) {
      // A platform-wide evidence set is required before the stage advances.
      await CanaryEvidenceService.requireComplete(null);
    }
    const { rows } = await client.query(
      `UPDATE autonomy_global_control
          SET kill_switch = $1, rollout_stage = $2, updated_by = $3, updated_at = NOW()
        WHERE id = TRUE
        RETURNING *`,
      [killSwitch, rolloutStage, actorId]
    );
    await recordPolicyChange(client, {
      scope: 'global',
      projectId: null,
      projectName: 'platform',
      actorType,
      actorId,
      previousPolicy: { killSwitch: current.kill_switch, rolloutStage: currentStage },
      newPolicy: { killSwitch, rolloutStage },
      reason,
    });
    return {
      killSwitch: rows[0].kill_switch,
      envKillSwitch: envKillSwitch(),
      rolloutStage: normalizeStage(rows[0].rollout_stage),
      updatedBy: rows[0].updated_by == null ? null : Number(rows[0].updated_by),
      updatedAt: rows[0].updated_at,
    };
  });
}

async function listCanaryProjects() {
  const { rows } = await pool.query(
    `SELECT cp.project_id, cp.enabled_by, cp.created_at, p.name
       FROM autonomy_canary_projects cp
       LEFT JOIN projects p ON p.id = cp.project_id
      ORDER BY cp.created_at DESC`
  );
  return rows.map((row) => ({
    projectId: Number(row.project_id),
    projectName: row.name || null,
    enabledBy: row.enabled_by == null ? null : Number(row.enabled_by),
    createdAt: row.created_at,
  }));
}

async function setCanaryProject(projectId, enabled, {
  actorType = 'human',
  actorId = null,
  reason = null,
} = {}) {
  const id = positiveId(projectId, 'projectId');
  if (enabled) await CanaryEvidenceService.requireComplete(id);
  return transaction(async (client) => {
    const projectResult = await client.query(
      'SELECT id, name FROM projects WHERE id = $1 FOR UPDATE',
      [id]
    );
    const project = projectResult.rows[0];
    if (!project) throw new NotFoundError('Project not found');
    if (enabled) {
      await client.query(
        `INSERT INTO autonomy_canary_projects (project_id, enabled_by)
         VALUES ($1, $2)
         ON CONFLICT (project_id) DO UPDATE SET enabled_by = EXCLUDED.enabled_by`,
        [id, actorId]
      );
    } else {
      await client.query(
        'DELETE FROM autonomy_canary_projects WHERE project_id = $1',
        [id]
      );
    }
    await recordPolicyChange(client, {
      scope: 'project',
      projectId: id,
      projectName: project.name,
      actorType,
      actorId,
      previousPolicy: { canary: !enabled },
      newPolicy: { canary: Boolean(enabled) },
      reason,
    });
    return { projectId: id, canary: Boolean(enabled) };
  });
}

async function canaryState(projectId) {
  const id = positiveId(projectId, 'projectId');
  const [control, allowlisted, evidence, projectKill] = await Promise.all([
    getGlobalControl(),
    isCanaryProject(id),
    CanaryEvidenceService.gate(id),
    pool.query(
      'SELECT kill_switch FROM project_autonomy_policies WHERE project_id = $1',
      [id]
    ),
  ]);
  const rollout = await AutonomyRolloutService.evaluateProject(id, {
    globalControl: control,
    explicitAllowlisted: allowlisted,
    evidenceGate: evidence,
    projectKillSwitch: Boolean(projectKill.rows[0]?.kill_switch),
  });
  return {
    projectId: id,
    rolloutStage: rollout.rolloutStage,
    globalStage: rollout.globalStage,
    allowlisted: rollout.allowlisted,
    explicitAllowlisted: rollout.explicitAllowlisted,
    cohort: rollout.cohort,
    killSwitch: rollout.killSwitch,
    evidence: evidence.evidence,
    missingEvidence: evidence.missing,
    evidenceOk: rollout.evidenceOk,
    d14Ready: rollout.d14Ready,
    paused: rollout.paused,
    pauseReasons: rollout.pauseReasons,
    triggers: rollout.triggers,
    thresholds: rollout.thresholds,
    template: rollout.template,
    keysAllowed: rollout.keysAllowed,
    allowed: rollout.allowed,
  };
}

async function killSwitchState(projectId) {
  const project = await loadProject(projectId);
  const { rows } = await pool.query(
    `SELECT kill_switch FROM project_autonomy_policies WHERE project_id = $1`,
    [project.id]
  );
  const global = await getGlobalControl();
  const projectKill = Boolean(rows[0]?.kill_switch);
  return {
    active: global.envKillSwitch || global.killSwitch || projectKill,
    env: global.envKillSwitch,
    global: global.killSwitch,
    project: projectKill,
  };
}

module.exports = {
  MODES,
  CANARY_MODES,
  ROLLOUT_STAGES,
  STAGE_RANK,
  DEFAULT_POLICY,
  BASELINE,
  DEFAULT_MODE,
  getProjectPolicy,
  updateProjectPolicy,
  getGlobalControl,
  updateGlobalControl,
  listCanaryProjects,
  setCanaryProject,
  canaryState,
  isCanaryProject,
  assertCanaryMode,
  killSwitchState,
  classifyPaths,
  baselineHits,
  projectHits,
  matchesPattern,
  normalizePath,
  normalizePolicy,
  mergePolicy,
  envKillSwitch,
};
