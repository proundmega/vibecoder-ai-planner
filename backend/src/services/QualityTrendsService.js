const { pool } = require('../db');
const { redactText } = require('../utils/harnessRedaction');
const { ValidationError, NotFoundError } = require('../errors/HttpError');

/**
 * fg-171 (fg-37 D1 / fg-161 D1): read-only quality trend aggregation.
 *
 * The service never adds storage or model calls. It reads the existing
 * project-scoped eval_runs, harness_runs and qa_verifications tables, tolerates
 * missing tables/empty windows (null/empty values, never fabricated scores) and
 * returns only bounded, redacted counts, rates and curated labels.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_REASON_CHARS = 200;
const MAX_REASONS = 10;
const MAX_QA_TREND_ROWS = 4000;
const MAX_QA_GROUP_ROWS = 2000;
const MAX_QA_TICKET_ROWS = 500;
const MAX_TICKETS = 20;
const MAX_PROFILES = 20;
const MAX_LABEL_CHARS = 200;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const QA_STATUSES = Object.freeze(['queued', 'claimed', 'completed', 'failed', 'cancelled']);
const QA_VERDICTS = Object.freeze(['pass', 'fail', 'partial', 'error']);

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

function computeRange({ from = null, to = null, days = DEFAULT_DAYS, now = new Date() } = {}) {
  const end = parseDate(to, 'to', now);
  let requestedDays = DEFAULT_DAYS;
  if (days !== undefined && days !== null && days !== '') {
    requestedDays = Number(days);
    if (!Number.isInteger(requestedDays) || requestedDays < 1 || requestedDays > MAX_DAYS) {
      throw new ValidationError(`days must be an integer between 1 and ${MAX_DAYS}`);
    }
  }
  const defaultStart = new Date(end.getTime() - requestedDays * DAY_MS);
  const start = parseDate(from, 'from', defaultStart);
  if (start.getTime() > end.getTime()) {
    throw new ValidationError('from must not be after to');
  }
  if (end.getTime() - start.getTime() > MAX_DAYS * DAY_MS) {
    throw new ValidationError(`date range must not exceed ${MAX_DAYS} days`);
  }
  const spanDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / DAY_MS));
  return {
    from: start,
    to: end,
    days: Math.min(MAX_DAYS, spanDays),
  };
}

function normalizeLimit(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_LIMIT;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
    throw new ValidationError(`limit must be an integer between 1 and ${MAX_LIMIT}`);
  }
  return parsed;
}

function normalizeProfileId(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw new ValidationError('profileId must be a UUID');
  }
  return value.trim().toLowerCase();
}

function isMissingRelation(error) {
  if (!error) return false;
  if (error.code === '42P01') return true;
  return /relation "[^"]+" does not exist/i.test(String(error.message || ''));
}

async function safeQuery(sql, params) {
  try {
    const result = await pool.query(sql, params);
    return { rows: result?.rows || [], available: true };
  } catch (error) {
    if (isMissingRelation(error)) {
      return { rows: [], available: false };
    }
    throw error;
  }
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value, digits = 4) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const factor = 10 ** digits;
  const rounded = Math.round((parsed + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function rateOrNull(numerator, denominator) {
  if (!denominator || denominator <= 0) return null;
  return round(numerator / denominator, 4);
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function dayOrNull(value) {
  const iso = isoOrNull(value);
  return iso ? iso.slice(0, 10) : null;
}

function sanitizeString(value, max = MAX_LABEL_CHARS) {
  if (value === null || value === undefined) return null;
  const redacted = redactText(String(value));
  const cleaned = String(redacted ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > max ? `${cleaned.slice(0, max)}[truncated]` : cleaned;
}

function parseJson(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function asObject(value) {
  const parsed = parseJson(value);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

function integerOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000_000) return null;
  return parsed;
}

function rateValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return null;
  return round(parsed, 4);
}

function metricGroup(value) {
  const source = asObject(value);
  if (!source) return null;
  const group = {
    precision: rateValue(source.precision),
    recall: rateValue(source.recall),
    f1: rateValue(source.f1),
    accuracy: rateValue(source.accuracy),
  };
  if (Object.values(group).every((item) => item === null)) return null;
  return group;
}

function extractCalibrationMetrics(metadata) {
  const root = asObject(metadata);
  if (!root) return null;
  const nested = ['calibration', 'reviewerCalibration', 'reviewer_calibration', 'calibration_result']
    .map((key) => asObject(root[key]))
    .find(Boolean);
  const base = nested || root;
  const verdict = metricGroup(base.verdict ?? base.verdict_metrics);
  const findings = metricGroup(base.findings ?? base.finding_metrics);
  const sampleSize = integerOrNull(base.sampleSize ?? base.sample_size);
  const labeledSamples = integerOrNull(base.labeledSamples ?? base.labeled_samples);
  const unlabeledSamples = integerOrNull(base.unlabeledSamples ?? base.unlabeled_samples);
  if (!verdict && !findings
      && sampleSize === null && labeledSamples === null && unlabeledSamples === null) {
    return null;
  }
  return { sampleSize, labeledSamples, unlabeledSamples, verdict, findings };
}

function serializeEvalRun(row) {
  if (!row) return null;
  return {
    id: row.id || null,
    runKey: sanitizeString(row.run_key, 128),
    kind: row.kind || null,
    model: sanitizeString(row.model, MAX_LABEL_CHARS),
    provider: sanitizeString(row.provider, MAX_LABEL_CHARS),
    promptVersion: sanitizeString(row.prompt_version, MAX_LABEL_CHARS),
    startedAt: isoOrNull(row.started_at),
    finishedAt: isoOrNull(row.finished_at),
    passRate: numberOrNull(row.pass_rate),
    verifyPassRate: numberOrNull(row.verify_pass_rate),
    avgCostUsd: numberOrNull(row.avg_cost_usd),
    avgTokens: numberOrNull(row.avg_tokens),
    avgDurationMs: numberOrNull(row.avg_duration_ms),
    createdAt: isoOrNull(row.created_at),
  };
}

function emptyEvaluation(available) {
  return {
    instrumented: available,
    tableAvailable: available,
    source: 'eval_runs',
    totalRuns: 0,
    byKind: { coding: 0, adversarial: 0, calibration: 0 },
    averages: { passRate: null, verifyPassRate: null, avgCostUsd: null },
    latest: null,
    runs: [],
    trend: [],
  };
}

async function buildEvaluation(projectId, range, limit) {
  const params = [projectId, range.from.toISOString(), range.to.toISOString()];
  const summary = await safeQuery(
    `SELECT COUNT(*)::int AS total_runs,
            COUNT(*) FILTER (WHERE kind = 'coding')::int AS coding,
            COUNT(*) FILTER (WHERE kind = 'adversarial')::int AS adversarial,
            COUNT(*) FILTER (WHERE kind = 'calibration')::int AS calibration,
            AVG(pass_rate) AS avg_pass_rate,
            AVG(verify_pass_rate) AS avg_verify_pass_rate,
            AVG(avg_cost_usd) AS avg_cost_usd
       FROM eval_runs
      WHERE project_id = $1
        AND COALESCE(finished_at, started_at) >= $2
        AND COALESCE(finished_at, started_at) <= $3`,
    params
  );
  if (!summary.available) return emptyEvaluation(false);
  const row = summary.rows[0] || {};
  const runsResult = await safeQuery(
    `SELECT id, project_id, run_key, kind, model, provider, prompt_version,
            started_at, finished_at, pass_rate, verify_pass_rate,
            avg_cost_usd, avg_tokens, avg_duration_ms, created_at
       FROM eval_runs
      WHERE project_id = $1
        AND COALESCE(finished_at, started_at) >= $2
        AND COALESCE(finished_at, started_at) <= $3
      ORDER BY COALESCE(finished_at, started_at) DESC, created_at DESC, id DESC
      LIMIT $4`,
    [...params, limit]
  );
  if (!runsResult.available) return emptyEvaluation(false);
  const runs = runsResult.rows.map(serializeEvalRun).filter(Boolean);
  return {
    instrumented: true,
    tableAvailable: true,
    source: 'eval_runs',
    totalRuns: Number(row.total_runs || 0),
    byKind: {
      coding: Number(row.coding || 0),
      adversarial: Number(row.adversarial || 0),
      calibration: Number(row.calibration || 0),
    },
    averages: {
      passRate: numberOrNull(row.avg_pass_rate),
      verifyPassRate: numberOrNull(row.avg_verify_pass_rate),
      avgCostUsd: numberOrNull(row.avg_cost_usd),
    },
    latest: runs[0] || null,
    runs,
    trend: runs.slice().reverse(),
  };
}

function emptyCalibration(available) {
  return {
    instrumented: available,
    tableAvailable: available,
    source: 'eval_runs(kind=calibration)',
    runCount: 0,
    latest: null,
    latestMetrics: null,
    trend: [],
  };
}

async function buildCalibration(projectId, range, limit) {
  const result = await safeQuery(
    `SELECT id, project_id, run_key, kind, model, provider, prompt_version,
            started_at, finished_at, pass_rate, verify_pass_rate,
            avg_cost_usd, avg_tokens, avg_duration_ms, metadata, created_at
       FROM eval_runs
      WHERE project_id = $1
        AND kind = 'calibration'
        AND COALESCE(finished_at, started_at) >= $2
        AND COALESCE(finished_at, started_at) <= $3
      ORDER BY COALESCE(finished_at, started_at) DESC, created_at DESC, id DESC
      LIMIT $4`,
    [projectId, range.from.toISOString(), range.to.toISOString(), limit]
  );
  if (!result.available) return emptyCalibration(false);
  const runs = result.rows.map((row) => ({
    ...serializeEvalRun(row),
    metrics: extractCalibrationMetrics(row.metadata),
  }));
  const latestWithMetrics = runs.find((run) => run.metrics !== null) || null;
  return {
    instrumented: true,
    tableAvailable: true,
    source: 'eval_runs(kind=calibration)',
    runCount: runs.length,
    latest: runs[0] || null,
    latestMetrics: latestWithMetrics
      ? {
        runId: latestWithMetrics.id,
        runKey: latestWithMetrics.runKey,
        finishedAt: latestWithMetrics.finishedAt,
        metrics: latestWithMetrics.metrics,
      }
      : null,
    trend: runs.slice().reverse().map((run) => ({
      id: run.id,
      runKey: run.runKey,
      finishedAt: run.finishedAt,
      passRate: run.passRate,
      verifyPassRate: run.verifyPassRate,
      avgCostUsd: run.avgCostUsd,
      metrics: run.metrics,
    })),
  };
}

function classifyJudgeError(error) {
  const text = String(error || '').trim();
  const redacted = redactText(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const incomplete = /^Goal judge incomplete after (\d+) round\(s\):?\s*/i.exec(redacted);
  if (incomplete) {
    return {
      verdict: 'incomplete',
      rounds: Number(incomplete[1]) || null,
      reason: sanitizeString(redacted.slice(incomplete[0].length), MAX_REASON_CHARS),
    };
  }
  const failed = /^Goal judge failed:?\s*/i.exec(redacted);
  if (failed) {
    return {
      verdict: 'failed',
      rounds: null,
      reason: sanitizeString(redacted.slice(failed[0].length), MAX_REASON_CHARS),
    };
  }
  if (/goal judge/i.test(redacted)) {
    return {
      verdict: 'failed',
      rounds: null,
      reason: sanitizeString(redacted, MAX_REASON_CHARS),
    };
  }
  return null;
}

function emptyJudge(available) {
  return {
    instrumented: false,
    tableAvailable: available,
    source: 'harness_runs.error',
    observed: 0,
    verdicts: { complete: null, incomplete: 0, failed: 0 },
    score: { samples: 0, average: null, min: null, max: null },
    phases: [],
    missingReasons: [],
    failureReasons: [],
    trend: [],
  };
}

function topReasons(counts) {
  return Array.from(counts.entries())
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .slice(0, MAX_REASONS)
    .map(([reason, count]) => ({ reason, count }));
}

async function buildJudge(projectId, range) {
  const result = await safeQuery(
    `SELECT r.id, r.status, r.started_at, r.finished_at, r.error
       FROM harness_runs r
       LEFT JOIN tickets t ON t.id = r.ticket_id
      WHERE COALESCE(r.project_id, t.project_id) = $1
        AND r.error ILIKE '%Goal judge%'
        AND COALESCE(r.finished_at, r.started_at) >= $2
        AND COALESCE(r.finished_at, r.started_at) <= $3
      ORDER BY COALESCE(r.finished_at, r.started_at) DESC
      LIMIT 1000`,
    [projectId, range.from.toISOString(), range.to.toISOString()]
  );
  if (!result.available) return emptyJudge(false);

  const outcomes = [];
  for (const row of result.rows) {
    const classified = classifyJudgeError(row.error);
    if (!classified) continue;
    const day = dayOrNull(row.finished_at ?? row.started_at) || 'unknown';
    outcomes.push({ day, ...classified });
  }

  let incomplete = 0;
  let failed = 0;
  const missingCounts = new Map();
  const failureCounts = new Map();
  const dayMap = new Map();
  for (const outcome of outcomes) {
    const bucket = dayMap.get(outcome.day) || {
      day: outcome.day, observed: 0, incomplete: 0, failed: 0,
    };
    bucket.observed += 1;
    if (outcome.verdict === 'incomplete') {
      incomplete += 1;
      bucket.incomplete += 1;
      const key = outcome.reason || 'missing feedback not recorded';
      missingCounts.set(key, (missingCounts.get(key) || 0) + 1);
    } else {
      failed += 1;
      bucket.failed += 1;
      if (outcome.reason) {
        failureCounts.set(outcome.reason, (failureCounts.get(outcome.reason) || 0) + 1);
      }
    }
    dayMap.set(outcome.day, bucket);
  }

  const trend = Array.from(dayMap.values())
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(-MAX_LIMIT);

  return {
    instrumented: outcomes.length > 0,
    tableAvailable: true,
    source: 'harness_runs.error',
    observed: outcomes.length,
    verdicts: { complete: null, incomplete, failed },
    score: { samples: 0, average: null, min: null, max: null },
    phases: outcomes.length > 0 ? [{ phase: 'goal-judge', count: outcomes.length }] : [],
    missingReasons: topReasons(missingCounts),
    failureReasons: topReasons(failureCounts),
    trend,
  };
}

function emptyQa(available) {
  return {
    instrumented: available,
    tableAvailable: available,
    source: 'qa_verifications',
    total: 0,
    byStatus: { queued: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 },
    verdicts: { pass: 0, fail: 0, partial: 0, error: 0 },
    rates: { pass: null, fail: null, partial: null, error: null },
    byProfile: [],
    byTicket: [],
    trend: [],
  };
}

function emptyVerdicts() {
  return { pass: 0, fail: 0, partial: 0, error: 0 };
}

function qaRates(verdicts) {
  const total = QA_VERDICTS.reduce((sum, verdict) => sum + verdicts[verdict], 0);
  const rates = {};
  for (const verdict of QA_VERDICTS) {
    rates[verdict] = rateOrNull(verdicts[verdict], total);
  }
  return rates;
}

function addVerdict(verdicts, value, count) {
  if (QA_VERDICTS.includes(value)) {
    verdicts[value] += count;
  }
}

async function buildQa(projectId, range, profileId) {
  const baseParams = [
    projectId,
    range.from.toISOString(),
    range.to.toISOString(),
    profileId,
  ];
  const where = `project_id = $1
        AND COALESCE(completed_at, updated_at, created_at) >= $2
        AND COALESCE(completed_at, updated_at, created_at) <= $3
        AND ($4::uuid IS NULL OR profile_id = $4::uuid)`;

  const [groupsRes, trendRes, ticketsRes] = await Promise.all([
    safeQuery(
      `SELECT profile_id, status, verdict, COUNT(*)::int AS count
         FROM qa_verifications
        WHERE ${where}
        GROUP BY profile_id, status, verdict
        LIMIT $5`,
      [...baseParams, MAX_QA_GROUP_ROWS]
    ),
    safeQuery(
      `SELECT to_char(date_trunc('day', COALESCE(completed_at, updated_at, created_at) AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
              status, verdict, COUNT(*)::int AS count
         FROM qa_verifications
        WHERE ${where}
        GROUP BY 1, 2, 3
        ORDER BY 1 ASC
        LIMIT $5`,
      [...baseParams, MAX_QA_TREND_ROWS]
    ),
    safeQuery(
      `SELECT ticket_id, status, verdict, COUNT(*)::int AS count,
              MAX(COALESCE(completed_at, updated_at, created_at)) AS last_at
         FROM qa_verifications
        WHERE ${where}
        GROUP BY ticket_id, status, verdict
        ORDER BY MAX(COALESCE(completed_at, updated_at, created_at)) DESC
        LIMIT $5`,
      [...baseParams, MAX_QA_TICKET_ROWS]
    ),
  ]);
  if (!groupsRes.available) return emptyQa(false);

  const byStatus = { queued: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 };
  const verdicts = emptyVerdicts();
  const profiles = new Map();
  const tickets = new Map();
  let total = 0;

  for (const row of groupsRes.rows) {
    const count = Number(row.count) || 0;
    if (count <= 0) continue;
    total += count;
    const status = QA_STATUSES.includes(row.status) ? row.status : 'unknown';
    byStatus[status] = (byStatus[status] || 0) + count;
    addVerdict(verdicts, row.verdict, count);

    const profileKey = row.profile_id == null ? 'none' : String(row.profile_id);
    const profile = profiles.get(profileKey) || {
      profileId: row.profile_id == null ? null : String(row.profile_id),
      total: 0,
      verdicts: emptyVerdicts(),
    };
    profile.total += count;
    addVerdict(profile.verdicts, row.verdict, count);
    profiles.set(profileKey, profile);
  }

  const byProfile = Array.from(profiles.values())
    .map((profile) => ({
      profileId: profile.profileId,
      total: profile.total,
      verdicts: profile.verdicts,
      rates: qaRates(profile.verdicts),
    }))
    .sort((a, b) => (b.total - a.total)
      || String(a.profileId || '').localeCompare(String(b.profileId || '')))
    .slice(0, MAX_PROFILES);

  if (ticketsRes.available) {
    for (const row of ticketsRes.rows) {
      const count = Number(row.count) || 0;
      if (count <= 0) continue;
      const key = String(row.ticket_id);
      const ticket = tickets.get(key) || {
        ticketId: Number(row.ticket_id),
        total: 0,
        verdicts: emptyVerdicts(),
        statuses: { queued: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 },
        lastAt: isoOrNull(row.last_at),
      };
      ticket.total += count;
      addVerdict(ticket.verdicts, row.verdict, count);
      if (QA_STATUSES.includes(row.status)) {
        ticket.statuses[row.status] += count;
      }
      const iso = isoOrNull(row.last_at);
      if (iso && (!ticket.lastAt || iso > ticket.lastAt)) ticket.lastAt = iso;
      tickets.set(key, ticket);
    }
  }
  const byTicket = Array.from(tickets.values())
    .map((ticket) => ({
      ticketId: ticket.ticketId,
      total: ticket.total,
      verdicts: ticket.verdicts,
      rates: qaRates(ticket.verdicts),
      statuses: ticket.statuses,
      lastAt: ticket.lastAt,
    }))
    .sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || ''))
      || a.ticketId - b.ticketId)
    .slice(0, MAX_TICKETS);

  let trend = [];
  if (trendRes.available) {
    const days = new Map();
    for (const row of trendRes.rows) {
      const count = Number(row.count) || 0;
      if (count <= 0) continue;
      const day = String(row.day || '').slice(0, 10) || 'unknown';
      const bucket = days.get(day) || {
        day,
        total: 0,
        pass: 0,
        partial: 0,
        fail: 0,
        error: 0,
      };
      bucket.total += count;
      if (QA_VERDICTS.includes(row.verdict)) {
        bucket[row.verdict] += count;
      }
      days.set(day, bucket);
    }
    trend = Array.from(days.values())
      .sort((a, b) => a.day.localeCompare(b.day))
      .slice(-MAX_LIMIT);
  }

  return {
    instrumented: true,
    tableAvailable: true,
    source: 'qa_verifications',
    total,
    byStatus,
    verdicts,
    rates: qaRates(verdicts),
    byProfile,
    byTicket,
    trend,
  };
}

class QualityTrendsService {
  async getProjectTrends(projectId, {
    from = null,
    to = null,
    days = DEFAULT_DAYS,
    limit = DEFAULT_LIMIT,
    profileId = null,
    now = new Date(),
  } = {}) {
    const id = positiveId(projectId, 'projectId');
    const range = computeRange({ from, to, days, now });
    const parsedLimit = normalizeLimit(limit);
    const parsedProfileId = normalizeProfileId(profileId);

    const project = await pool.query(
      'SELECT id FROM projects WHERE id = $1 AND deleted_at IS NULL',
      [id]
    );
    if (!project.rows || project.rows.length === 0) {
      throw new NotFoundError('Project not found');
    }

    const [evaluation, calibration, judge, qa] = await Promise.all([
      buildEvaluation(id, range, parsedLimit),
      buildCalibration(id, range, parsedLimit),
      buildJudge(id, range),
      buildQa(id, range, parsedProfileId),
    ]);

    return {
      projectId: id,
      generatedAt: now.toISOString(),
      range: {
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        days: range.days,
      },
      filters: {
        limit: parsedLimit,
        profileId: parsedProfileId,
      },
      evaluation,
      calibration,
      judge,
      qa,
    };
  }
}

module.exports = new QualityTrendsService();
module.exports.QualityTrendsService = QualityTrendsService;
module.exports.computeRange = computeRange;
module.exports.extractCalibrationMetrics = extractCalibrationMetrics;
module.exports.classifyJudgeError = classifyJudgeError;
module.exports.DEFAULT_DAYS = DEFAULT_DAYS;
module.exports.MAX_DAYS = MAX_DAYS;
module.exports.DEFAULT_LIMIT = DEFAULT_LIMIT;
module.exports.MAX_LIMIT = MAX_LIMIT;
