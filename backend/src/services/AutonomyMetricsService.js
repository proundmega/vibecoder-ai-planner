const { pool } = require('../db');
const AutonomyRiskService = require('./AutonomyRiskService');
const { redactText } = require('../utils/harnessRedaction');
const {
  ValidationError,
  NotFoundError,
} = require('../errors/HttpError');

/**
 * fg-156: bounded autonomy outcome and escaped-defect metrics.
 *
 * Metrics are derived from canonical decision/sample/merge/verification/
 * usage rows. No mutable source-of-truth tables are duplicated and payloads
 * contain only bounded counts, rates and curated labels (never prompts,
 * secrets or raw provider/model output).
 */

const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 366;
const MAX_MODEL_LABEL = 120;

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function parseDate(value, field, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError(`${field} must be a valid date`);
  }
  return date;
}

function dateRange({ from = null, to = null, now = new Date() } = {}) {
  const end = parseDate(to, 'to', now);
  const defaultStart = new Date(end.getTime() - DEFAULT_RANGE_DAYS * 24 * 60 * 60 * 1000);
  const start = parseDate(from, 'from', defaultStart);
  if (start.getTime() > end.getTime()) {
    throw new ValidationError('from must not be after to');
  }
  const days = (end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000);
  if (days > MAX_RANGE_DAYS) {
    throw new ValidationError(`date range must not exceed ${MAX_RANGE_DAYS} days`);
  }
  return { from: start, to: end };
}

function roundRatio(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.round(parsed * 10000) / 10000;
}

function ratio(numerator, denominator) {
  const top = Number(numerator) || 0;
  const bottom = Number(denominator) || 0;
  return bottom > 0 ? roundRatio(top / bottom) : 0;
}

function safeLabel(value, fallback = 'unknown') {
  if (value === null || value === undefined || value === '') return fallback;
  return redactText(String(value)).slice(0, MAX_MODEL_LABEL);
}

function validateFilters({ tier = null, template = null, model = null } = {}) {
  let normalTier = null;
  if (tier !== null && tier !== undefined && tier !== '') {
    const value = String(tier).trim().toLowerCase();
    if (!AutonomyRiskService.TIERS.includes(value)) {
      throw new ValidationError(`tier must be one of: ${AutonomyRiskService.TIERS.join(', ')}`);
    }
    normalTier = value;
  }
  let normalTemplate = null;
  if (template !== null && template !== undefined && template !== '') {
    normalTemplate = AutonomyRiskService.templateName(template);
  }
  let normalModel = null;
  if (model !== null && model !== undefined && model !== '') {
    const text = String(model).trim();
    if (text.length > MAX_MODEL_LABEL) {
      throw new ValidationError(`model must be at most ${MAX_MODEL_LABEL} characters`);
    }
    normalModel = text;
  }
  return { tier: normalTier, template: normalTemplate, model: normalModel };
}

function computeMetrics({
  projectId,
  from,
  to,
  decisionRows = [],
  sampleRows = [],
  mergeRow = {},
  costRow = {},
} = {}) {
  const decisions = {
    total: 0,
    autoApproved: 0,
    allowed: 0,
    autoMerged: 0,
    wouldMerge: 0,
    downgraded: 0,
    human: 0,
    vetoed: 0,
    byMode: {},
    byDecision: {},
    byTier: {},
    byTemplate: {},
    byModel: {},
  };
  let lowRiskAuto = 0;
  let lowRiskTotal = 0;
  for (const row of Array.isArray(decisionRows) ? decisionRows : []) {
    const count = Number(row.count) || 0;
    if (count <= 0) continue;
    const mode = safeLabel(row.mode || 'unknown', 'unknown');
    const decision = safeLabel(row.decision || 'unknown', 'unknown');
    const tier = AutonomyRiskService.TIERS.includes(row.risk_tier)
      ? row.risk_tier
      : 'unknown';
    const template = row.policy_template
      ? safeLabel(row.policy_template, 'unknown')
      : 'unknown';
    const model = safeLabel(row.model || 'unknown', 'unknown');
    decisions.total += count;
    decisions.byMode[mode] = (decisions.byMode[mode] || 0) + count;
    decisions.byDecision[decision] = (decisions.byDecision[decision] || 0) + count;
    decisions.byTier[tier] = (decisions.byTier[tier] || 0) + count;
    decisions.byTemplate[template] = (decisions.byTemplate[template] || 0) + count;
    decisions.byModel[model] = (decisions.byModel[model] || 0) + count;
    if (decision === 'auto_approve') decisions.autoApproved += count;
    if (decision === 'allow') decisions.allowed += count;
    if (decision === 'merged') decisions.autoMerged += count;
    if (decision === 'would_merge') decisions.wouldMerge += count;
    if (decision === 'downgraded') decisions.downgraded += count;
    if (decision === 'human') decisions.human += count;
    if (decision === 'vetoed') decisions.vetoed += count;
    if (tier === 'low') {
      lowRiskTotal += count;
      if (['auto_approve', 'allow', 'merged'].includes(decision)) {
        lowRiskAuto += count;
      }
    }
  }

  const samples = {
    total: 0,
    pending: 0,
    confirmed: 0,
    vetoed: 0,
    expired: 0,
    byTier: {},
    byTemplate: {},
  };
  for (const row of Array.isArray(sampleRows) ? sampleRows : []) {
    const count = Number(row.count) || 0;
    if (count <= 0) continue;
    const status = safeLabel(row.status || 'unknown', 'unknown');
    const tier = AutonomyRiskService.TIERS.includes(row.risk_tier)
      ? row.risk_tier
      : 'unknown';
    const template = row.policy_template
      ? safeLabel(row.policy_template, 'unknown')
      : 'unknown';
    samples.total += count;
    if (status in samples) samples[status] += count;
    samples.byTier[tier] = (samples.byTier[tier] || 0) + count;
    samples.byTemplate[template] = (samples.byTemplate[template] || 0) + count;
  }
  const resolvedSamples = samples.confirmed + samples.vetoed;

  const merged = Number(mergeRow.merged) || 0;
  const verificationTotal = Number(mergeRow.verification_total) || 0;
  const verificationFailed = Number(mergeRow.verification_failed) || 0;
  const incidents = Number(mergeRow.incidents) || 0;
  const rollbacks = Number(mergeRow.rollbacks) || 0;
  const queueFailed = Number(mergeRow.queue_failed) || 0;
  const postMergeCiFailures = Number(mergeRow.post_merge_ci_failures) || 0;
  const usageCost = Number(costRow.usage_cost_usd) || 0;
  const rawAvgApproval = costRow.avg_time_to_approval_seconds;
  const avgApproval = rawAvgApproval === null || rawAvgApproval === undefined
    || rawAvgApproval === ''
    ? null
    : Number(rawAvgApproval);

  const autoExecuted = decisions.autoApproved + decisions.allowed + decisions.autoMerged;
  const rates = {
    autoApproveRate: ratio(decisions.autoApproved, decisions.total),
    autoAllowRate: ratio(decisions.allowed, decisions.total),
    autoExecutedRate: ratio(autoExecuted, decisions.total),
    mergedRate: ratio(decisions.autoMerged, decisions.total),
    downgradedRate: ratio(decisions.downgraded, decisions.total),
    humanOverrideRate: ratio(decisions.human + decisions.vetoed, decisions.total),
    sampleConfirmRate: ratio(samples.confirmed, resolvedSamples),
    sampleVetoRate: ratio(samples.vetoed, resolvedSamples),
    verificationFailureRate: ratio(verificationFailed, verificationTotal),
    rollbackRate: ratio(rollbacks, merged),
    postMergeCiFailureRate: ratio(postMergeCiFailures, merged),
    queueFailureRate: ratio(queueFailed, merged + queueFailed),
  };

  return {
    projectId: Number(projectId),
    range: {
      from: from instanceof Date ? from.toISOString() : from,
      to: to instanceof Date ? to.toISOString() : to,
    },
    decisions,
    coverage: {
      lowRiskTotal,
      lowRiskAuto,
      autoCoverageOfLowRisk: ratio(lowRiskAuto, lowRiskTotal),
    },
    samples: {
      ...samples,
      resolved: resolvedSamples,
      confirmRate: rates.sampleConfirmRate,
      vetoRate: rates.sampleVetoRate,
    },
    merge: {
      merged,
      verificationTotal,
      verificationFailed,
      verificationFailureRate: rates.verificationFailureRate,
      incidents,
      rollbacks,
      queueFailed,
      postMergeCiFailures,
      usageCostUsd: Math.round(usageCost * 1e6) / 1e6,
      costPerMergedTicketUsd: merged > 0
        ? Math.round((usageCost / merged) * 1e6) / 1e6
        : null,
      avgTimeToApprovalSeconds: avgApproval !== null
        && Number.isFinite(avgApproval) && avgApproval >= 0
        ? Math.round(avgApproval * 1000) / 1000
        : null,
    },
    rates,
    calibration: {
      sampleVetoRate: rates.sampleVetoRate,
      verificationFailureRate: rates.verificationFailureRate,
      rollbackRate: rates.rollbackRate,
      postMergeCiFailureRate: rates.postMergeCiFailureRate,
      queueFailureRate: rates.queueFailureRate,
      autoCoverageOfLowRisk: ratio(lowRiskAuto, lowRiskTotal),
    },
  };
}

class AutonomyMetricsService {
  async getProjectMetrics(projectId, {
    from = null,
    to = null,
    tier = null,
    template = null,
    model = null,
    now = new Date(),
  } = {}) {
    const id = positiveId(projectId, 'projectId');
    const range = dateRange({ from, to, now });
    const filters = validateFilters({ tier, template, model });
    const project = await pool.query(
      'SELECT id FROM projects WHERE id = $1 AND deleted_at IS NULL',
      [id]
    );
    if (!project.rows?.[0]) throw new NotFoundError('Project not found');

    const baseParams = [
      id,
      range.from.toISOString(),
      range.to.toISOString(),
      filters.tier,
      filters.template,
      filters.model,
    ];
    const [decisionsResult, samplesResult, mergeResult, costResult] = await Promise.all([
      pool.query(
        `SELECT ad.mode, ad.decision, ad.policy_template, ad.risk_tier,
                COALESCE(ta.estimator_model, 'unknown') AS model,
                COUNT(*)::int AS count
           FROM autonomy_decisions ad
           JOIN tickets t ON t.id = ad.ticket_id
           LEFT JOIN ticket_assessments ta ON ta.id = ad.assessment_id
          WHERE t.project_id = $1
            AND ad.created_at >= $2 AND ad.created_at <= $3
            AND ($4::text IS NULL OR ad.risk_tier = $4)
            AND ($5::text IS NULL OR ad.policy_template = $5)
            AND ($6::text IS NULL OR COALESCE(ta.estimator_model, 'unknown') = $6)
          GROUP BY 1, 2, 3, 4, 5
          LIMIT 500`,
        baseParams
      ),
      pool.query(
        `SELECT status, risk_tier, policy_template, COUNT(*)::int AS count
           FROM autonomy_sample_reviews
          WHERE project_id = $1
            AND selected_at >= $2 AND selected_at <= $3
            AND ($4::text IS NULL OR risk_tier = $4)
            AND ($5::text IS NULL OR policy_template = $5)
          GROUP BY 1, 2, 3
          LIMIT 500`,
        baseParams.slice(0, 5)
      ),
      pool.query(
        `SELECT
           (SELECT count(*)::int FROM merge_queue m
              JOIN tickets t ON t.id = m.ticket_id
             WHERE t.project_id = $1 AND m.status = 'merged'
               AND COALESCE(m.merged_at, m.updated_at) >= $2
               AND COALESCE(m.merged_at, m.updated_at) <= $3) AS merged,
           (SELECT count(*)::int FROM merge_verifications v
             WHERE v.project_id = $1
               AND COALESCE(v.verified_at, v.created_at) >= $2
               AND COALESCE(v.verified_at, v.created_at) <= $3) AS verification_total,
           (SELECT count(*)::int FROM merge_verifications v
             WHERE v.project_id = $1
               AND COALESCE(v.verified_at, v.created_at) >= $2
               AND COALESCE(v.verified_at, v.created_at) <= $3
               AND v.status IN ('failed', 'timeout')) AS verification_failed,
           (SELECT count(*)::int FROM merge_incidents i
             WHERE i.project_id = $1 AND i.opened_at >= $2 AND i.opened_at <= $3) AS incidents,
           (SELECT count(*)::int FROM merge_incidents i
             WHERE i.project_id = $1 AND i.opened_at >= $2 AND i.opened_at <= $3
               AND i.status IN ('rollback_requested', 'rolled_back')) AS rollbacks,
           (SELECT count(*)::int FROM merge_queue m
              JOIN tickets t ON t.id = m.ticket_id
             WHERE t.project_id = $1 AND m.status = 'failed'
               AND COALESCE(m.updated_at, m.enqueued_at) >= $2
               AND COALESCE(m.updated_at, m.enqueued_at) <= $3) AS queue_failed,
           (SELECT count(*)::int FROM ci_builds b
             JOIN merge_queue m
               ON m.ticket_id = b.ticket_id
              AND m.project_id = b.project_id
              AND m.status = 'merged'
              AND m.merged_at IS NOT NULL
             JOIN tickets t ON t.id = b.ticket_id
             WHERE t.project_id = $1
               AND b.status IN ('failure', 'error')
               AND COALESCE(b.updated_at, b.created_at) >= $2
               AND COALESCE(b.updated_at, b.created_at) <= $3
               AND COALESCE(b.updated_at, b.created_at) >= m.merged_at) AS post_merge_ci_failures`,
        [id, range.from.toISOString(), range.to.toISOString()]
      ),
      pool.query(
        `SELECT
           COALESCE((SELECT SUM(hu.cost_usd) FROM harness_usage hu
              WHERE hu.project_id = $1
                AND hu.created_at >= $2 AND hu.created_at <= $3), 0) AS usage_cost_usd,
           (SELECT AVG(EXTRACT(EPOCH FROM (a.created_at - t.created_at)))
              FROM approval_requests a
              JOIN tickets t ON t.id = a.ticket_id
             WHERE t.project_id = $1
               AND a.status = 'approved'
               AND a.created_at >= $2 AND a.created_at <= $3) AS avg_time_to_approval_seconds`,
        [id, range.from.toISOString(), range.to.toISOString()]
      ),
    ]);

    const metrics = computeMetrics({
      projectId: id,
      from: range.from,
      to: range.to,
      decisionRows: decisionsResult.rows || [],
      sampleRows: samplesResult.rows || [],
      mergeRow: mergeResult.rows?.[0] || {},
      costRow: costResult.rows?.[0] || {},
    });
    return {
      ...metrics,
      filters: {
        projectId: id,
        tier: filters.tier,
        template: filters.template,
        model: filters.model ? safeLabel(filters.model, 'unknown') : null,
      },
    };
  }
}

const instance = new AutonomyMetricsService();
module.exports = instance;
module.exports.AutonomyMetricsService = AutonomyMetricsService;
module.exports.computeMetrics = computeMetrics;
module.exports.dateRange = dateRange;
module.exports.validateFilters = validateFilters;
module.exports.MAX_RANGE_DAYS = MAX_RANGE_DAYS;
module.exports.DEFAULT_RANGE_DAYS = DEFAULT_RANGE_DAYS;
