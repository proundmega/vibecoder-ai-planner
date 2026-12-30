const { ValidationError } = require('../errors/HttpError');

/**
 * fg-156: deterministic risk tiers and explainable policy templates.
 *
 * Classification is pure and fail-closed: missing/malformed/conflicting
 * evidence, fixed baseline paths, new dependencies, deleted/large diffs and
 * high/critical risk never auto-execute. Templates only describe a bounded
 * policy envelope; fg-139's stage/allowlist/evidence gate and fg-151's
 * exact-SHA review attestation remain authoritative.
 */

const TIERS = Object.freeze(['low', 'medium', 'high', 'critical']);
const TIER_RANK = Object.freeze({ low: 0, medium: 1, high: 2, critical: 3 });
const ACTIONS = Object.freeze(['off', 'shadow', 'auto_approve', 'auto_merge_low_risk']);
const ACTION_RANK = Object.freeze({
  off: 0,
  shadow: 1,
  auto_approve: 2,
  auto_merge_low_risk: 3,
});

const DEFAULT_TEMPLATE = 'conservative';
const TEMPLATE_NAMES = Object.freeze(['conservative', 'standard', 'high_throughput']);

const TEMPLATES = Object.freeze({
  conservative: Object.freeze({
    name: 'conservative',
    description: 'Low-risk only, small diffs, 100% human audit sampling.',
    maxTier: 'low',
    maxEffort: 12,
    maxRisk: 20,
    minConfidence: 0.90,
    allowedAction: 'shadow',
    dailyCap: 2,
    sampleRate: 100,
    maxFiles: 5,
    maxChangedLines: 150,
    pauseThresholds: Object.freeze({
      sampleVetoRate: 0,
      rollbackCount: 0,
      verificationFailureRate: 0.05,
      budgetUtilization: 0.80,
      errorRate: 0.05,
    }),
  }),
  standard: Object.freeze({
    name: 'standard',
    description: 'Low-risk auto-approval, bounded diffs, 25% human audit sampling.',
    maxTier: 'low',
    maxEffort: 20,
    maxRisk: 35,
    minConfidence: 0.85,
    allowedAction: 'auto_approve',
    dailyCap: 5,
    sampleRate: 25,
    maxFiles: 10,
    maxChangedLines: 400,
    pauseThresholds: Object.freeze({
      sampleVetoRate: 0.05,
      rollbackCount: 1,
      verificationFailureRate: 0.10,
      budgetUtilization: 0.90,
      errorRate: 0.10,
    }),
  }),
  high_throughput: Object.freeze({
    name: 'high_throughput',
    description: 'Low/medium low-risk auto-merge, larger bounded diffs, 10% sampling.',
    maxTier: 'medium',
    maxEffort: 35,
    maxRisk: 55,
    minConfidence: 0.75,
    allowedAction: 'auto_merge_low_risk',
    dailyCap: 15,
    sampleRate: 10,
    maxFiles: 20,
    maxChangedLines: 800,
    pauseThresholds: Object.freeze({
      sampleVetoRate: 0.10,
      rollbackCount: 2,
      verificationFailureRate: 0.15,
      budgetUtilization: 1,
      errorRate: 0.15,
    }),
  }),
});

const OVERRIDE_KEYS = new Set([
  'maxTier',
  'maxEffort',
  'maxRisk',
  'minConfidence',
  'allowedAction',
  'dailyCap',
  'sampleRate',
  'maxFiles',
  'maxChangedLines',
  'pauseThresholds',
]);
const BASELINE_BYPASS_KEY = /(baseline|waive|ignore|bypass|allowSecurity)/i;

function templateName(value) {
  const normalized = String(value == null ? DEFAULT_TEMPLATE : value)
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  if (!TEMPLATE_NAMES.includes(normalized)) {
    throw new ValidationError(
      `policyTemplate must be one of: ${TEMPLATE_NAMES.join(', ')}`
    );
  }
  return normalized;
}

function getTemplate(name = DEFAULT_TEMPLATE) {
  const key = templateName(name);
  return TEMPLATES[key];
}

function boundedNumber(value, field, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${field} must be between ${min} and ${max}`);
  }
  return parsed;
}

/**
 * Resolve one code-owned template with optional tightening overrides. Any
 * attempt to raise a bound or bypass the fixed baseline is rejected; the
 * baseline itself is enforced again during classification regardless.
 */
function resolveTemplate(name = DEFAULT_TEMPLATE, overrides = {}) {
  const base = getTemplate(name);
  if (overrides == null) return cloneTemplate(base);
  if (typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new ValidationError('template overrides must be an object');
  }
  for (const key of Object.keys(overrides)) {
    if (BASELINE_BYPASS_KEY.test(key) || key === 'additionalDenyPaths' || key === 'baselinePaths') {
      throw new ValidationError(`template override cannot modify the fixed baseline: ${key}`);
    }
    if (!OVERRIDE_KEYS.has(key)) {
      throw new ValidationError(`unsupported template override: ${key}`);
    }
  }
  const resolved = cloneTemplate(base);
  if (overrides.maxTier !== undefined) {
    const tier = String(overrides.maxTier).toLowerCase();
    if (!TIERS.includes(tier)) {
      throw new ValidationError(`maxTier must be one of: ${TIERS.join(', ')}`);
    }
    if (TIER_RANK[tier] > TIER_RANK[base.maxTier]) {
      throw new ValidationError('template override cannot relax maxTier');
    }
    resolved.maxTier = tier;
  }
  if (overrides.allowedAction !== undefined) {
    const action = String(overrides.allowedAction).toLowerCase();
    if (!ACTIONS.includes(action)) {
      throw new ValidationError(`allowedAction must be one of: ${ACTIONS.join(', ')}`);
    }
    if (ACTION_RANK[action] > ACTION_RANK[base.allowedAction]) {
      throw new ValidationError('template override cannot relax allowedAction');
    }
  }
  if (overrides.maxEffort !== undefined) {
    resolved.maxEffort = boundedNumber(overrides.maxEffort, 'maxEffort', 0, 100);
    if (resolved.maxEffort > base.maxEffort) {
      throw new ValidationError('template override cannot relax maxEffort');
    }
  }
  if (overrides.maxRisk !== undefined) {
    resolved.maxRisk = boundedNumber(overrides.maxRisk, 'maxRisk', 0, 100);
    if (resolved.maxRisk > base.maxRisk) {
      throw new ValidationError('template override cannot relax maxRisk');
    }
  }
  if (overrides.minConfidence !== undefined) {
    resolved.minConfidence = boundedNumber(overrides.minConfidence, 'minConfidence', 0, 1);
    if (resolved.minConfidence < base.minConfidence) {
      throw new ValidationError('template override cannot relax minConfidence');
    }
  }
  if (overrides.dailyCap !== undefined) {
    const cap = Number(overrides.dailyCap);
    if (!Number.isInteger(cap) || cap < 0 || cap > base.dailyCap) {
      throw new ValidationError('dailyCap must be an integer within the template cap');
    }
    resolved.dailyCap = cap;
  }
  if (overrides.sampleRate !== undefined) {
    resolved.sampleRate = boundedNumber(overrides.sampleRate, 'sampleRate', 0, 100);
  }
  if (overrides.maxFiles !== undefined) {
    const files = Number(overrides.maxFiles);
    if (!Number.isInteger(files) || files < 1 || files > base.maxFiles) {
      throw new ValidationError('maxFiles must be an integer within the template cap');
    }
    resolved.maxFiles = files;
  }
  if (overrides.maxChangedLines !== undefined) {
    const lines = Number(overrides.maxChangedLines);
    if (!Number.isInteger(lines) || lines < 1 || lines > base.maxChangedLines) {
      throw new ValidationError('maxChangedLines must be an integer within the template cap');
    }
    resolved.maxChangedLines = lines;
  }
  if (overrides.pauseThresholds !== undefined) {
    if (!overrides.pauseThresholds || typeof overrides.pauseThresholds !== 'object') {
      throw new ValidationError('pauseThresholds must be an object');
    }
    for (const [key, value] of Object.entries(overrides.pauseThresholds)) {
      if (!(key in base.pauseThresholds)) {
        throw new ValidationError(`unsupported pause threshold: ${key}`);
      }
      const bound = Number(value);
      if (!Number.isFinite(bound) || bound < 0) {
        throw new ValidationError(`pauseThresholds.${key} must be non-negative`);
      }
      if (bound > base.pauseThresholds[key]) {
        throw new ValidationError(`pauseThresholds.${key} cannot relax the template threshold`);
      }
      resolved.pauseThresholds[key] = bound;
    }
  }
  return resolved;
}

function cloneTemplate(template) {
  return {
    ...template,
    pauseThresholds: { ...template.pauseThresholds },
  };
}

function effectiveTemplateFromPolicy(policy = {}) {
  const name = policy.policyTemplate ?? policy.policy_template ?? DEFAULT_TEMPLATE;
  const overrides = {};
  const rawSampleRate = policy.sampleRate ?? policy.sample_rate;
  if (rawSampleRate !== undefined && rawSampleRate !== null && rawSampleRate !== '') {
    overrides.sampleRate = Number(rawSampleRate);
  }
  return {
    template: resolveTemplate(name, overrides),
    templateEnabled: Boolean(policy.templateEnabled ?? policy.template_enabled),
  };
}

function isTestPath(path) {
  const value = String(path || '').toLowerCase();
  return /(^|\/)(__tests__|tests?|spec)\//.test(value)
    || /\.(test|spec)\.[^.]+$/.test(value);
}

function deriveAssessmentTier(risk, band) {
  let tier = risk >= 85 ? 'critical' : risk >= 60 ? 'high' : risk >= 30 ? 'medium' : 'low';
  if (band === 'critical') tier = 'critical';
  else if (band === 'high' && TIER_RANK[tier] < TIER_RANK.high) {
    return { tier: 'high', conflict: true };
  } else if (band === 'medium' && tier === 'low') {
    return { tier: 'medium', conflict: true };
  } else if (band === 'low' && TIER_RANK[tier] > TIER_RANK.low) {
    return { tier: 'high', conflict: true };
  }
  return { tier, conflict: false };
}

/**
 * Deterministic, explainable risk classification.
 * @param {object} context stored evidence/policy snapshot
 * @returns {{tier:string, reasons:Array<{code:string,detail:string}>,
 *   eligible:boolean, allowedAction:string, sampleRate:number,
 *   template:string, limits:object, checks:object}}
 */
function classify(context = {}) {
  const policy = context.policy || {};
  const templateNameValue = context.template
    || context.policyTemplate
    || policy.policyTemplate
    || policy.policy_template
    || DEFAULT_TEMPLATE;
  const overrides = {};
  if (context.templateOverrides && typeof context.templateOverrides === 'object') {
    Object.assign(overrides, context.templateOverrides);
  }
  const rawRate = context.sampleRate ?? policy.sampleRate ?? policy.sample_rate;
  if (rawRate !== undefined && rawRate !== null && rawRate !== '') {
    overrides.sampleRate = Number(rawRate);
  }
  const template = resolveTemplate(templateNameValue, overrides);
  const templateEnabled = context.templateEnabled !== undefined
    ? Boolean(context.templateEnabled)
    : Boolean(policy.templateEnabled ?? policy.template_enabled);
  const mode = context.mode ?? policy.mode ?? null;
  const requireTests = (policy.requireTests ?? policy.require_tests) !== false;

  const reasons = [];
  const failures = [];
  let tier = 'low';
  const explain = (code, detail) => reasons.push({ code, detail });
  const deny = (code, detail) => {
    failures.push({ code, detail });
    reasons.push({ code, detail });
  };
  const escalate = (next) => {
    if (TIER_RANK[next] > TIER_RANK[tier]) tier = next;
  };

  // 1. Fixed baseline / project deny paths: immutable regardless of templates.
  const diff = context.diff || null;
  const files = diff && Array.isArray(diff.files) ? diff.files : [];
  const paths = Array.isArray(context.paths)
    ? context.paths
    : Array.isArray(diff?.paths)
      ? diff.paths
      : files.map((file) => file && (file.filename || file.path)).filter(Boolean);
  let pathHits = [];
  try {
    // Lazy require avoids a module-init cycle with AutonomyPolicyService.
    const policyService = require('./AutonomyPolicyService');
    pathHits = policyService.classifyPaths(paths, policy.additionalDenyPaths || []);
  } catch {
    // Never fail open on a baseline-classification error: unknown path state
    // always escalates to human review.
    deny(
      'baseline_check_failed',
      'The fixed baseline path classification could not be evaluated'
    );
    escalate('critical');
  }
  for (const hit of pathHits) {
    deny('baseline_path', `${hit.path} is ${hit.category} and always requires a human`);
    escalate('critical');
  }

  // 2. Stored assessment: missing/malformed/conflicting evidence fails closed.
  const assessment = context.assessment || null;
  if (!assessment) {
    deny('assessment_missing', 'Stored risk/effort assessment is missing');
    escalate('high');
  } else {
    const effort = Number(assessment.effort);
    const risk = Number(assessment.risk);
    const confidence = Number(assessment.confidence);
    const band = String(assessment.band || '').toLowerCase();
    const missingInfo = assessment.missingInfo || assessment.missing_info || [];
    if (!Number.isFinite(effort) || effort < 0 || effort > 100
        || !Number.isFinite(risk) || risk < 0 || risk > 100
        || !Number.isFinite(confidence) || confidence < 0 || confidence > 1
        || !['low', 'medium', 'high'].includes(band)) {
      deny('assessment_invalid', 'Stored assessment fields are missing or invalid');
      escalate('high');
    } else {
      const derived = deriveAssessmentTier(risk, band);
      escalate(derived.tier);
      if (derived.conflict) {
        deny('conflicting_evidence', `Assessment risk ${risk} conflicts with band ${band}`);
        escalate('high');
      }
      explain(
        derived.tier === 'critical' ? 'risk_critical'
          : derived.tier === 'high' ? 'risk_high'
            : derived.tier === 'medium' ? 'risk_medium' : 'risk_low',
        `Assessment risk ${risk} (band ${band}) maps to ${derived.tier}`
      );
      if (effort > template.maxEffort) {
        deny('effort_exceeded', `Effort ${effort} exceeds template cap ${template.maxEffort}`);
        escalate('high');
      }
      if (risk > template.maxRisk) {
        deny('risk_exceeded', `Assessment risk ${risk} exceeds template maxRisk ${template.maxRisk}`);
        escalate('high');
      }
      if (confidence < template.minConfidence) {
        deny(
          'confidence_below_min',
          `Confidence ${confidence} is below template minimum ${template.minConfidence}`
        );
        escalate('high');
      }
      if (Array.isArray(missingInfo) && missingInfo.length > 0) {
        deny('missing_information', 'The assessment records missing information');
        escalate('high');
      }
    }
  }

  // 3. Diff facts: missing evidence and risky structural changes fail closed.
  let changedFiles = 0;
  let changedLines = 0;
  let testsChanged = false;
  let testsDeleted = false;
  if (!diff) {
    deny('diff_missing', 'Provider diff evidence is missing');
    escalate('high');
  } else {
    changedFiles = Number.isFinite(Number(diff.changedFiles))
      ? Number(diff.changedFiles)
      : files.length;
    changedLines = Number.isFinite(Number(diff.changedLines))
      ? Number(diff.changedLines)
      : files.reduce((total, file) => {
        const changes = Number(file?.changes);
        if (Number.isFinite(changes) && changes >= 0) return total + changes;
        return total + (Number(file?.additions) || 0) + (Number(file?.deletions) || 0);
      }, 0);
    const testPaths = paths.filter(isTestPath);
    const removedFile = files.some((file) => (
      isTestPath(file?.filename || file?.path) && String(file?.status || '').toLowerCase() === 'removed'
    ));
    testsChanged = diff.testsChanged !== undefined
      ? Boolean(diff.testsChanged)
      : testPaths.some((path) => !files.some((file) => (
        (file?.filename || file?.path) === path
        && String(file?.status || '').toLowerCase() === 'removed'
      ))) || testPaths.length > 0;
    testsDeleted = diff.testsDeleted !== undefined ? Boolean(diff.testsDeleted) : removedFile;
    if (!Number.isFinite(changedFiles) || changedFiles < 0
        || !Number.isFinite(changedLines) || changedLines < 0) {
      deny('diff_invalid', 'Diff size metadata is invalid');
      escalate('high');
    } else if (changedFiles > template.maxFiles || changedLines > template.maxChangedLines) {
      deny(
        'diff_too_large',
        `Diff ${changedFiles} files/${changedLines} lines exceeds template cap `
          + `${template.maxFiles}/${template.maxChangedLines}`
      );
      escalate('high');
    } else if (changedFiles > Math.ceil(template.maxFiles / 2)
        || changedLines > Math.ceil(template.maxChangedLines / 2)) {
      escalate('medium');
      explain('diff_medium', `Diff ${changedFiles} files/${changedLines} lines is medium-sized`);
    }
    if (testsDeleted) {
      deny('tests_deleted', 'The diff deletes a test file');
      escalate('high');
    }
    if (requireTests && !testsChanged) {
      deny('tests_missing', 'The diff adds or modifies no test files');
      escalate('high');
    }
    if (Number(diff.newDependencies || context.newDependencies || 0) > 0) {
      deny('new_dependencies', 'New dependencies require human review');
      escalate('high');
    }
    if (diff.migrations === true || context.migrationsChanged === true) {
      deny('migrations_changed', 'Database migrations require human review');
      escalate('high');
    }
  }

  // 4. Required checks / review attestation / traceability from stored rows.
  const checks = context.checks || null;
  if (!checks) {
    deny('checks_missing', 'Required check evidence is missing');
    escalate('high');
  } else {
    const state = String(checks.state || checks.ciState || '').toLowerCase();
    const green = checks.requiredChecksOk !== false
      && (checks.passed === true || state === 'success');
    if (!green) {
      deny('checks_not_green', `Required checks are ${state || 'missing'}`);
      escalate('high');
    }
  }
  const attestation = context.attestation || null;
  if (!attestation || attestation.approved !== true) {
    deny('attestation_required', 'Exact-SHA review attestation is required');
    escalate('high');
  }
  const traceability = context.traceability || null;
  if (!traceability || traceability.ok !== true) {
    deny('traceability_incomplete', 'Requirement traceability is missing or incomplete');
    escalate('high');
  }
  if (context.reviewedSha && traceability?.evidenceSha
      && String(context.reviewedSha).toLowerCase()
        !== String(traceability.evidenceSha).toLowerCase()) {
    deny('conflicting_evidence', 'Traceability SHA does not match the reviewed SHA');
    escalate('high');
  }

  const maxTierRank = TIER_RANK[template.maxTier];
  const hardDenied = tier === 'high' || tier === 'critical'
    || failures.some((failure) => (
      failure.code === 'baseline_path' || failure.code === 'new_dependencies'
      || failure.code === 'migrations_changed'
    ));
  const eligible = !hardDenied && failures.length === 0
    && TIER_RANK[tier] <= maxTierRank;
  let allowedAction = eligible ? template.allowedAction : 'off';
  if (mode === 'off' || (mode == null && !templateEnabled)) {
    allowedAction = 'off';
  } else if (mode === 'shadow') {
    allowedAction = 'shadow';
  } else if (mode === 'auto_approve'
      && ACTION_RANK[allowedAction] > ACTION_RANK.auto_approve) {
    allowedAction = 'auto_approve';
  }
  if (allowedAction === 'auto_merge_low_risk' && TIER_RANK[tier] > TIER_RANK.medium) {
    allowedAction = 'off';
  }
  if (TIER_RANK[tier] > TIER_RANK[template.maxTier]) {
    allowedAction = 'off';
  }

  if (reasons.length === 0) {
    explain('risk_low', 'All deterministic low-risk conditions are satisfied');
  }

  return {
    tier,
    reasons,
    eligible,
    allowedAction,
    sampleRate: template.sampleRate,
    template: template.name,
    templateName: template.name,
    templateEnabled,
    limits: {
      maxTier: template.maxTier,
      maxEffort: template.maxEffort,
      maxRisk: template.maxRisk,
      minConfidence: template.minConfidence,
      maxFiles: template.maxFiles,
      maxChangedLines: template.maxChangedLines,
      dailyCap: template.dailyCap,
    },
    checks: {
      changedFiles,
      changedLines,
      testsChanged,
      testsDeleted,
      baselineHits: pathHits,
    },
  };
}

module.exports = {
  TIERS,
  TIER_RANK,
  ACTIONS,
  ACTION_RANK,
  TEMPLATE_NAMES,
  TEMPLATES,
  DEFAULT_TEMPLATE,
  getTemplate,
  resolveTemplate,
  effectiveTemplateFromPolicy,
  classify,
  templateName,
};
