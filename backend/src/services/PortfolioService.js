const { pool } = require('../db');
const { redactText } = require('../utils/harnessRedaction');
const AutonomyPolicyService = require('./AutonomyPolicyService');
const {
  ValidationError,
  ForbiddenError,
  ConflictError,
} = require('../errors/HttpError');

/**
 * fg-153: permission-scoped portfolio overview and unified attention feed.
 *
 * Both reads are strictly visibility-scoped in SQL and reuse existing
 * canonical tables. The service never writes or returns credentials, prompts,
 * raw logs or provider error bodies.
 */

const DEFAULT_OVERVIEW_LIMIT = 50;
const MAX_OVERVIEW_LIMIT = 100;
const DEFAULT_ATTENTION_LIMIT = 50;
const MAX_ATTENTION_LIMIT = 100;
const MAX_SCAN_PER_SOURCE = 500;
const MAX_CURSOR_OFFSET = 1000;
const DEFAULT_WARN_RATIO = 0.8;
const MAX_TITLE_CHARS = 120;
const MAX_SUMMARY_CHARS = 220;
const DEFAULT_DAILY_COST_USD = 20;
const DEFAULT_MAX_STATES = 500;
const DEFAULT_SAVED_VIEWS_LIMIT = 20;
const MAX_SAVED_VIEWS_LIMIT = 50;
const ATTENTION_STATE_VALUES = Object.freeze(['unread', 'read', 'dismissed']);
const ATTENTION_STATE_FILTERS = Object.freeze(['active', 'unread', 'read', 'dismissed', 'all']);
const ATTENTION_ID_PREFIXES = new Set([
  'approval',
  'question',
  'ticket_blocked',
  'ticket_stale',
  'ci',
  'merge_queue',
  'external_merge',
  'run_stale',
  'run_error',
  'budget',
  'kill_switch',
  'canary_not_ready',
  'autonomy_sample',
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SEVERITY_RANK = Object.freeze({
  critical: 4,
  high: 3,
  normal: 2,
  info: 1,
});

const VALID_SEVERITIES = new Set(Object.keys(SEVERITY_RANK));
const ATTENTION_TYPES = Object.freeze([
  'approval_pending',
  'question_pending',
  'ticket_blocked',
  'ticket_stale',
  'ci_failure',
  'check_failure',
  'merge_queue_failed',
  'merge_conflict',
  'external_merge_reconciled',
  'run_stale',
  'run_error',
  'budget_alert',
  'kill_switch',
  'canary_not_ready',
  'autonomy_sample_pending',
]);
const VALID_ATTENTION_TYPES = new Set(ATTENTION_TYPES);

const VISIBILITY_PREDICATE = `($1::boolean = TRUE
  OR p.owner_id = $2
  OR EXISTS (
    SELECT 1 FROM project_memberships pm
    WHERE pm.project_id = p.id AND pm.user_id = $2
  ))`;

function requireHumanActor(user) {
  if (!user || user.agent) {
    throw new ForbiddenError('Human user required');
  }
  const rawId = user.userId ?? user.id;
  const userId = Number(rawId);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new ForbiddenError('Human user required');
  }
  return {
    userId,
    superAdmin: user.role === 'super_admin',
  };
}

function parseLimit(value, fallback, max, field) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new ValidationError(`${field} must be an integer between 1 and ${max}`);
  }
  return parsed;
}

function encodeCursor(offset) {
  return Buffer.from(`offset:${offset}`, 'utf8').toString('base64url');
}

function parseCursor(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value !== 'string' || value.length > 200 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ValidationError('cursor is invalid');
  }
  let decoded;
  try {
    decoded = Buffer.from(value, 'base64url').toString('utf8');
  } catch {
    throw new ValidationError('cursor is invalid');
  }
  const match = /^offset:(\d+)$/.exec(decoded);
  if (!match) throw new ValidationError('cursor is invalid');
  const offset = Number(match[1]);
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_CURSOR_OFFSET) {
    throw new ValidationError('cursor is out of bounds');
  }
  return offset;
}

function parsePositiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function parseOptionalProjectId(value) {
  if (value === undefined || value === null || value === '') return null;
  return parsePositiveId(value, 'projectId');
}

function parseOptionalType(value) {
  if (value === undefined || value === null || value === '') return null;
  const type = String(value).trim();
  if (!VALID_ATTENTION_TYPES.has(type)) {
    throw new ValidationError(`type must be one of: ${ATTENTION_TYPES.join(', ')}`);
  }
  return type;
}

function parseOptionalSeverity(value) {
  if (value === undefined || value === null || value === '') return null;
  const severity = String(value).trim().toLowerCase();
  if (!VALID_SEVERITIES.has(severity)) {
    throw new ValidationError('severity must be one of: critical, high, normal, info');
  }
  return severity;
}

function parseOptionalStateFilter(value) {
  if (value === undefined || value === null || value === '') return 'active';
  const state = String(value).trim().toLowerCase();
  if (!ATTENTION_STATE_FILTERS.includes(state)) {
    throw new ValidationError(`state must be one of: ${ATTENTION_STATE_FILTERS.join(', ')}`);
  }
  return state;
}

function parseAttentionStateValue(value) {
  const state = String(value || '').trim().toLowerCase();
  if (!ATTENTION_STATE_VALUES.includes(state)) {
    throw new ValidationError(`state must be one of: ${ATTENTION_STATE_VALUES.join(', ')}`);
  }
  return state;
}

function parseAttentionItemId(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw.length < 3 || raw.length > 200) {
    throw new ValidationError('itemId is invalid');
  }
  const match = /^([a-z][a-z0-9_]{0,40}):([A-Za-z0-9._-]{1,140})$/.exec(raw);
  if (!match || !ATTENTION_ID_PREFIXES.has(match[1])) {
    throw new ValidationError('itemId is invalid');
  }
  return { itemId: raw, itemType: match[1] };
}

function matchesStateFilter(itemState, filter) {
  if (filter === 'all') return true;
  if (filter === 'active') return itemState !== 'dismissed';
  return itemState === filter;
}

function parseViewName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new ValidationError('name must be 1 to 60 printable characters');
  }
  return name;
}

function parseSavedViewFilters(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('filters must be an object');
  }
  const allowedKeys = new Set(['projectId', 'type', 'severity', 'state']);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new ValidationError(`filters.${key} is not supported`);
    }
  }
  const filters = {};
  if (value.projectId !== undefined && value.projectId !== null && value.projectId !== '') {
    filters.projectId = parsePositiveId(value.projectId, 'projectId');
  }
  if (value.type !== undefined && value.type !== null && value.type !== '') {
    filters.type = parseOptionalType(value.type);
  }
  if (value.severity !== undefined && value.severity !== null && value.severity !== '') {
    filters.severity = parseOptionalSeverity(value.severity);
  }
  if (value.state !== undefined && value.state !== null && value.state !== '') {
    filters.state = parseOptionalStateFilter(value.state);
  }
  return filters;
}

function maxSavedViews() {
  const parsed = Number.parseInt(process.env.PORTFOLIO_MAX_SAVED_VIEWS, 10);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_SAVED_VIEWS_LIMIT;
  return Math.min(parsed, MAX_SAVED_VIEWS_LIMIT);
}

function mapStateRow(row) {
  return {
    itemId: String(row.attention_id),
    projectId: Number(row.project_id),
    itemType: row.item_type,
    state: row.state,
    createdAt: isoDate(row.created_at),
    updatedAt: isoDate(row.updated_at),
  };
}

function mapViewRow(row) {
  let filters = row.filters;
  if (typeof filters === 'string') {
    filters = parseJsonObject(filters) || {};
  }
  return {
    id: String(row.id),
    name: row.name,
    filters: filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {},
    createdAt: isoDate(row.created_at),
    updatedAt: isoDate(row.updated_at),
  };
}

function defaultDailyCostUsd() {
  const parsed = Number(process.env.HARNESS_DEFAULT_DAILY_COST_USD);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_DAILY_COST_USD;
}

function mergeLeaseSeconds() {
  const parsed = Number.parseInt(process.env.MERGE_QUEUE_LEASE_SECONDS, 10);
  if (!Number.isFinite(parsed) || parsed < 30) return 15 * 60;
  return Math.min(parsed, 24 * 60 * 60);
}

function killSwitchSources(row, envKilled) {
  const sources = [];
  if (envKilled) sources.push('env');
  if (row.global_kill_switch) sources.push('autonomy_global');
  if (row.project_kill_switch) sources.push('autonomy_project');
  if (row.harness_global_kill_switch) sources.push('harness_global');
  if (row.harness_project_kill_switch) sources.push('harness_project');
  return sources;
}

function canaryReadiness(mode, rolloutStage, canaryProject, evidenceKinds) {
  const requiredStage = mode === 'auto_merge_low_risk' ? 'low_risk' : 'auto_approve';
  const stageRank = AutonomyPolicyService.STAGE_RANK[rolloutStage] ?? 0;
  const requiredRank = AutonomyPolicyService.STAGE_RANK[requiredStage];
  return {
    ready: Boolean(canaryProject && evidenceKinds >= 3 && stageRank >= requiredRank),
    requiredStage,
  };
}

function parseJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function isMergeCheckFailure(row) {
  if (String(row.status || '').toLowerCase() !== 'failed') return false;
  const checks = parseJsonObject(row.checks);
  if (!checks) return false;
  const reason = String(checks.reason || '').trim().toLowerCase();
  const state = String(checks.state || '').trim().toLowerCase();
  const missing = Array.isArray(checks.missing) ? checks.missing : [];
  const failing = Array.isArray(checks.failing) ? checks.failing : [];
  if (reason.includes('check') || reason === 'no_checks_reported' || reason === 'checks_not_green') {
    return true;
  }
  if (state === 'failure' || state === 'pending' || state === 'unsupported') return true;
  if (missing.length > 0 || failing.length > 0) return true;
  return Boolean(checks.noEvidence);
}

function toNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function roundUsd(value) {
  return Math.round(toNumber(value, 0) * 1e6) / 1e6;
}

function roundRatio(value) {
  return Math.round(toNumber(value, 0) * 10000) / 10000;
}

function isoDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function latestIso(values) {
  let latest = 0;
  for (const value of values) {
    if (!value) continue;
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(date.getTime()) && date.getTime() > latest) {
      latest = date.getTime();
    }
  }
  return latest > 0 ? new Date(latest).toISOString() : null;
}

function cleanText(value, max) {
  if (value === null || value === undefined) return '';
  const redacted = redactText(String(value));
  const normalized = redacted.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

function indexByProject(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.project_id === undefined || row.project_id === null) continue;
    map.set(Number(row.project_id), row);
  }
  return map;
}

function finiteNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function curateSampleEvidence(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const objectValue = (item) => (
    item && typeof item === 'object' && !Array.isArray(item) ? item : null
  );
  const textOrNull = (item, max) => {
    const text = cleanText(item, max);
    return text || null;
  };
  const reasons = (Array.isArray(value.reasons) ? value.reasons : [])
    .slice(0, 10)
    .map((reason) => ({
      code: textOrNull(reason && reason.code, 80),
      message: textOrNull(reason && (reason.message || reason.detail), 300),
    }))
    .filter((reason) => reason.code || reason.message);
  const assessmentRaw = objectValue(value.assessment);
  const attestationRaw = objectValue(value.attestation);
  const checksRaw = objectValue(value.checks);
  const diffRaw = objectValue(value.diff);
  const mergeRaw = objectValue(value.merge);
  const verificationRaw = objectValue(value.verification);
  const paths = diffRaw && Array.isArray(diffRaw.paths)
    ? diffRaw.paths.slice(0, 20)
      .map((path) => textOrNull(path, 300))
      .filter(Boolean)
    : [];
  return {
    riskTier: textOrNull(value.riskTier || value.risk_tier, 20),
    template: textOrNull(value.template, 40),
    mode: textOrNull(value.mode, 40),
    decision: textOrNull(value.decision, 40),
    reviewedSha: textOrNull(value.reviewedSha || value.reviewed_sha, 128),
    reasons,
    assessment: assessmentRaw ? {
      effort: finiteNumberOrNull(assessmentRaw.effort),
      risk: finiteNumberOrNull(assessmentRaw.risk),
      confidence: finiteNumberOrNull(assessmentRaw.confidence),
      band: textOrNull(assessmentRaw.band, 20),
      estimatorModel: textOrNull(
        assessmentRaw.estimatorModel || assessmentRaw.estimator_model, 120
      ),
    } : null,
    attestation: attestationRaw ? {
      state: textOrNull(attestationRaw.state, 40),
      approved: attestationRaw.approved === true,
      reason: textOrNull(attestationRaw.reason, 160),
      reviewedSha: textOrNull(attestationRaw.reviewedSha, 128),
      attemptId: textOrNull(attestationRaw.attemptId, 64),
    } : null,
    checks: checksRaw ? {
      state: textOrNull(checksRaw.state || checksRaw.ciState, 40),
      headSha: textOrNull(checksRaw.headSha, 128),
      requiredChecksOk: checksRaw.requiredChecksOk !== false,
    } : null,
    diff: diffRaw ? {
      changedFiles: finiteNumberOrNull(diffRaw.changedFiles),
      changedLines: finiteNumberOrNull(diffRaw.changedLines),
      testsChanged: diffRaw.testsChanged === true,
      paths,
    } : null,
    merge: mergeRaw ? {
      queueId: textOrNull(mergeRaw.queueId || mergeRaw.queue_id, 64),
      mergeCommitSha: textOrNull(
        mergeRaw.mergeCommitSha || mergeRaw.merge_commit_sha, 128
      ),
      provider: textOrNull(mergeRaw.provider, 40),
      reviewedSha: textOrNull(mergeRaw.reviewedSha, 128),
    } : null,
    verification: verificationRaw ? {
      status: textOrNull(verificationRaw.status, 40),
      errorCode: textOrNull(
        verificationRaw.errorCode || verificationRaw.error_code, 80
      ),
    } : null,
  };
}

function buildAttentionItem({
  id,
  type,
  projectId,
  projectName = null,
  ticketId = null,
  runId = null,
  questionId = null,
  approvalId = null,
  sampleId = null,
  evidence = null,
  severity,
  title,
  summary,
  createdAt = null,
  link,
  action = null,
}) {
  return {
    id: String(id),
    type,
    projectId: Number(projectId),
    projectName: projectName ? cleanText(projectName, 120) : null,
    ticketId: ticketId === null || ticketId === undefined ? null : Number(ticketId),
    runId: runId ?? null,
    questionId: questionId === null || questionId === undefined ? null : Number(questionId),
    approvalId: approvalId === null || approvalId === undefined ? null : Number(approvalId),
    sampleId: sampleId === null || sampleId === undefined ? null : String(sampleId),
    evidence: evidence || null,
    severity,
    title: cleanText(title, MAX_TITLE_CHARS),
    summary: cleanText(summary, MAX_SUMMARY_CHARS),
    createdAt: isoDate(createdAt),
    link,
    action,
    state: 'unread',
    stateUpdatedAt: null,
  };
}

function linkForTicket(projectId, ticketId) {
  return `/projects/${projectId}/tickets/${ticketId}`;
}

function linkForRun(projectId, runId, ticketId = null) {
  if (runId) {
    return `/projects/${projectId}/harness?run=${encodeURIComponent(String(runId))}`;
  }
  return ticketId ? linkForTicket(projectId, ticketId) : `/projects/${projectId}/tickets`;
}

function questionActions(kind) {
  if (kind === 'permission') return ['allow', 'always', 'reject'];
  if (kind === 'doom_loop') return ['continue', 'abort'];
  return ['answer'];
}

class PortfolioService {
  async getVisibleProjects(actor, { limit, offset, projectId = null } = {}) {
    const params = [actor.superAdmin, actor.userId, limit + 1, offset];
    let projectClause = '';
    if (projectId !== null) {
      params.push(projectId);
      projectClause = `AND p.id = $${params.length}`;
    }
    return pool.query(
      `SELECT p.id, p.name, p.description, p.owner_id, p.created_at, p.updated_at
       FROM projects p
       WHERE p.deleted_at IS NULL
         AND ${VISIBILITY_PREDICATE}
         ${projectClause}
       ORDER BY COALESCE(p.updated_at, p.created_at) DESC, p.id DESC
       LIMIT $3 OFFSET $4`,
      params
    );
  }

  async getOverview(user, options = {}) {
    const actor = requireHumanActor(user);
    const limit = parseLimit(
      options.limit, DEFAULT_OVERVIEW_LIMIT, MAX_OVERVIEW_LIMIT, 'limit');
    const offset = parseCursor(options.cursor);

    const projectResult = await this.getVisibleProjects(actor, { limit, offset });
    let projectRows = Array.isArray(projectResult.rows) ? projectResult.rows : [];
    const hasMore = projectRows.length > limit;
    projectRows = projectRows.slice(0, limit);
    const page = {
      limit,
      hasMore,
      nextCursor: hasMore ? encodeCursor(offset + limit) : null,
    };

    if (projectRows.length === 0) {
      return { projects: [], page };
    }

    const ids = projectRows.map(row => Number(row.id));
    const [
      ticketsResult,
      runsResult,
      approvalsResult,
      questionsResult,
      mergeResult,
      ciResult,
      budgetResult,
      autonomyResult,
      repoResult,
      poolResult,
    ] = await Promise.all([
      pool.query(
        `SELECT t.project_id,
                COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE t.status = 'backlog')::int AS backlog,
                COUNT(*) FILTER (WHERE t.status = 'in_progress')::int AS in_progress,
                COUNT(*) FILTER (WHERE t.status = 'review')::int AS review,
                COUNT(*) FILTER (WHERE t.status = 'done')::int AS done,
                COUNT(*) FILTER (WHERE t.phase = 'blocked')::int AS blocked,
                COUNT(*) FILTER (WHERE t.phase = 'human_approval')::int AS human_approval,
                MAX(t.updated_at) AS last_activity_at
         FROM tickets t
         WHERE t.project_id = ANY($1::bigint[]) AND t.deleted_at IS NULL
         GROUP BY t.project_id`,
        [ids]
      ),
      pool.query(
        `SELECT COALESCE(r.project_id, t.project_id) AS project_id,
                COUNT(*) FILTER (WHERE r.status = 'running')::int AS active,
                COUNT(*) FILTER (
                  WHERE r.status = 'running'
                    AND r.heartbeat_at < NOW() - INTERVAL '15 minutes'
                )::int AS stale,
                MAX(r.heartbeat_at) AS last_activity_at
         FROM harness_runs r
         JOIN tickets t ON t.id = r.ticket_id
         WHERE COALESCE(r.project_id, t.project_id) = ANY($1::bigint[])
         GROUP BY 1`,
        [ids]
      ),
      pool.query(
        `SELECT t.project_id,
                COUNT(*)::int AS approvals,
                MAX(a.created_at) AS last_activity_at
         FROM approval_requests a
         JOIN tickets t ON t.id = a.ticket_id
         WHERE a.status = 'pending'
           AND t.project_id = ANY($1::bigint[])
           AND t.deleted_at IS NULL
         GROUP BY t.project_id`,
        [ids]
      ),
      pool.query(
        `SELECT q.project_id,
                COUNT(*)::int AS questions,
                MAX(q.created_at) AS last_activity_at
         FROM ticket_questions q
         WHERE q.status = 'pending' AND q.project_id = ANY($1::bigint[])
         GROUP BY q.project_id`,
        [ids]
      ),
      pool.query(
        `SELECT m.project_id,
                COUNT(*) FILTER (WHERE m.status IN ('queued', 'merging'))::int AS active,
                COUNT(*) FILTER (
                  WHERE m.status = 'failed'
                    AND m.updated_at >= NOW() - INTERVAL '7 days'
                )::int AS failed,
                MAX(m.updated_at) AS last_activity_at
         FROM merge_queue m
         WHERE m.project_id = ANY($1::bigint[])
         GROUP BY m.project_id`,
        [ids]
      ),
      pool.query(
        `SELECT b.project_id,
                COUNT(*) FILTER (
                  WHERE b.status IN ('failure', 'error')
                    AND b.updated_at >= NOW() - INTERVAL '7 days'
                )::int AS recent_failures,
                MAX(b.updated_at) FILTER (WHERE b.status IN ('failure', 'error')) AS last_failure_at,
                MAX(b.updated_at) AS last_activity_at
         FROM ci_builds b
         WHERE b.project_id = ANY($1::bigint[])
         GROUP BY b.project_id`,
        [ids]
      ),
      pool.query(
        `SELECT p.id AS project_id,
                COALESCE(u.spend_usd, 0) AS spend_usd,
                bp.daily_cost_usd AS cap_usd,
                COALESCE(bp.warn_ratio, $2) AS warn_ratio
         FROM projects p
         LEFT JOIN (
           SELECT hu.project_id, SUM(hu.cost_usd) AS spend_usd
           FROM harness_usage hu
           WHERE hu.project_id = ANY($1::bigint[])
             AND hu.created_at >= date_trunc('day', NOW())
           GROUP BY hu.project_id
         ) u ON u.project_id = p.id
         LEFT JOIN harness_budget_policies bp
           ON bp.project_id = p.id AND bp.scope = 'project'
         WHERE p.id = ANY($1::bigint[])`,
        [ids, DEFAULT_WARN_RATIO]
      ),
      pool.query(
        `SELECT p.id AS project_id,
                COALESCE(pol.mode, 'off') AS mode,
                COALESCE(pol.kill_switch, FALSE) AS project_kill_switch,
                COALESCE(ctrl.kill_switch, FALSE) AS global_kill_switch,
                EXISTS (
                  SELECT 1 FROM harness_kill_switches k
                  WHERE k.enabled = TRUE AND k.scope = 'global'
                ) AS harness_global_kill_switch,
                EXISTS (
                  SELECT 1 FROM harness_kill_switches k
                  WHERE k.enabled = TRUE AND k.scope = 'project' AND k.project_id = p.id
                ) AS harness_project_kill_switch,
                COALESCE(ctrl.rollout_stage, 'off') AS rollout_stage,
                EXISTS (
                  SELECT 1 FROM autonomy_canary_projects cp
                  WHERE cp.project_id = p.id
                ) AS canary_project,
                (
                  SELECT COUNT(DISTINCT e.kind)::int
                  FROM autonomy_canary_evidence e
                  WHERE e.status = 'active'
                    AND e.expires_at > NOW()
                    AND (e.project_id = p.id OR e.project_id IS NULL)
                ) AS evidence_kinds
         FROM projects p
         LEFT JOIN project_autonomy_policies pol ON pol.project_id = p.id
         LEFT JOIN autonomy_global_control ctrl ON ctrl.id = TRUE
         WHERE p.id = ANY($1::bigint[])`,
        [ids]
      ),
      pool.query(
        `SELECT p.id AS project_id,
                EXISTS (
                  SELECT 1 FROM project_repos r
                  WHERE r.project_id = p.id AND r.is_active = TRUE
                ) AS connected,
                (
                  SELECT r.provider FROM project_repos r
                  WHERE r.project_id = p.id AND r.is_active = TRUE
                  ORDER BY r.updated_at DESC NULLS LAST, r.id DESC
                  LIMIT 1
                ) AS provider,
                EXISTS (
                  SELECT 1 FROM project_ci_configs c
                  WHERE c.project_id = p.id AND c.enabled = TRUE
                ) AS ci_configured
         FROM projects p
         WHERE p.id = ANY($1::bigint[])`,
        [ids]
      ),
      pool.query(
        `SELECT project_id,
                COUNT(*) FILTER (WHERE state IN ('queued', 'spawning', 'running'))::int AS active,
                COUNT(*) FILTER (WHERE state = 'queued')::int AS queued,
                COUNT(*) FILTER (WHERE state = 'cleanup')::int AS cleanup,
                COUNT(*) FILTER (
                  WHERE state IN ('failed', 'expired', 'cancelled')
                    AND COALESCE(finished_at, created_at) >= NOW() - INTERVAL '7 days'
                )::int AS recent_failed,
                MAX(COALESCE(heartbeat_at, finished_at, created_at)) AS last_activity_at
         FROM pool_leases
         WHERE project_id = ANY($1::bigint[])
         GROUP BY project_id`,
        [ids]
      ),
    ]);

    const tickets = indexByProject(ticketsResult.rows);
    const runs = indexByProject(runsResult.rows);
    const approvals = indexByProject(approvalsResult.rows);
    const questions = indexByProject(questionsResult.rows);
    const mergeQueue = indexByProject(mergeResult.rows);
    const ci = indexByProject(ciResult.rows);
    const budgets = indexByProject(budgetResult.rows);
    const autonomy = indexByProject(autonomyResult.rows);
    const repos = indexByProject(repoResult.rows);
    const poolLeases = indexByProject(poolResult.rows);

    const envKilled = AutonomyPolicyService.envKillSwitch();
    const projects = projectRows.map((project) => {
      const id = Number(project.id);
      const ticketRow = tickets.get(id) || {};
      const runRow = runs.get(id) || {};
      const approvalRow = approvals.get(id) || {};
      const questionRow = questions.get(id) || {};
      const mergeRow = mergeQueue.get(id) || {};
      const ciRow = ci.get(id) || {};
      const budgetRow = budgets.get(id) || {};
      const autonomyRow = autonomy.get(id) || {};
      const repoRow = repos.get(id) || {};
      const poolRow = poolLeases.get(id) || {};

      const spendUsd = roundUsd(budgetRow.spend_usd);
      const capCandidate = budgetRow.cap_usd;
      const capUsd = capCandidate === null || capCandidate === undefined
        ? defaultDailyCostUsd()
        : roundUsd(capCandidate);
      const utilization = capUsd > 0 ? roundRatio(spendUsd / capUsd) : null;
      const mode = autonomyRow.mode || 'off';
      const rolloutStage = autonomyRow.rollout_stage || 'off';
      const evidenceKinds = toNumber(autonomyRow.evidence_kinds, 0);
      const canary = canaryReadiness(
        mode, rolloutStage, Boolean(autonomyRow.canary_project), evidenceKinds);
      const killSwitch = killSwitchSources(autonomyRow, envKilled);

      return {
        id,
        name: project.name,
        description: project.description ?? null,
        lastActivityAt: latestIso([
          project.updated_at,
          project.created_at,
          ticketRow.last_activity_at,
          runRow.last_activity_at,
          approvalRow.last_activity_at,
          questionRow.last_activity_at,
          mergeRow.last_activity_at,
          ciRow.last_activity_at,
          poolRow.last_activity_at,
        ]),
        ticketCounts: {
          total: toNumber(ticketRow.total, 0),
          backlog: toNumber(ticketRow.backlog, 0),
          inProgress: toNumber(ticketRow.in_progress, 0),
          review: toNumber(ticketRow.review, 0),
          done: toNumber(ticketRow.done, 0),
          blocked: toNumber(ticketRow.blocked, 0),
          humanApproval: toNumber(ticketRow.human_approval, 0),
        },
        runs: {
          active: toNumber(runRow.active, 0),
          stale: toNumber(runRow.stale, 0),
        },
        pendingActions: {
          approvals: toNumber(approvalRow.approvals, 0),
          questions: toNumber(questionRow.questions, 0),
        },
        mergeQueue: {
          active: toNumber(mergeRow.active, 0),
          failed: toNumber(mergeRow.failed, 0),
        },
        ci: {
          recentFailures: toNumber(ciRow.recent_failures, 0),
          lastFailureAt: isoDate(ciRow.last_failure_at),
        },
        budget: {
          spendUsd,
          capUsd,
          utilization,
        },
        autonomy: {
          mode,
          rolloutStage,
          canaryReady: canary.ready,
          killSwitch: killSwitch.length > 0,
          killSwitchSources: killSwitch,
        },
        repo: {
          connected: Boolean(repoRow.connected),
          provider: repoRow.provider || null,
          ciConfigured: Boolean(repoRow.ci_configured),
        },
        pool: {
          active: toNumber(poolRow.active, 0),
          queued: toNumber(poolRow.queued, 0),
          cleanup: toNumber(poolRow.cleanup, 0),
          recentFailed: toNumber(poolRow.recent_failed, 0),
        },
      };
    });

    return { projects, page };
  }

  async assertVisibleProject(actor, projectId) {
    const result = await pool.query(
      `SELECT 1 FROM projects p
       WHERE p.id = $3
         AND p.deleted_at IS NULL
         AND ${VISIBILITY_PREDICATE}
       LIMIT 1`,
      [actor.superAdmin, actor.userId, projectId]
    );
    if (!Array.isArray(result.rows) || result.rows.length === 0) {
      throw new ForbiddenError('Project is not visible');
    }
  }

  async getAttention(user, filters = {}) {
    const actor = requireHumanActor(user);
    const limit = parseLimit(
      filters.limit, DEFAULT_ATTENTION_LIMIT, MAX_ATTENTION_LIMIT, 'limit');
    const offset = parseCursor(filters.cursor);
    const projectId = parseOptionalProjectId(filters.projectId);
    const typeFilter = parseOptionalType(filters.type);
    const severityFilter = parseOptionalSeverity(filters.severity);
    const stateFilter = parseOptionalStateFilter(filters.state);

    if (projectId !== null) {
      await this.assertVisibleProject(actor, projectId);
    }

    const sourceLimit = Math.min(
      MAX_SCAN_PER_SOURCE,
      Math.max(limit + offset + 1, 50)
    );
    const params = [actor.superAdmin, actor.userId, projectId, sourceLimit];
    const envKilled = AutonomyPolicyService.envKillSwitch();
    const defaultCap = defaultDailyCostUsd();
    const leaseSeconds = mergeLeaseSeconds();
    const projectClause = 'AND ($3::bigint IS NULL OR p.id = $3)';
    const scopedWhere = `${VISIBILITY_PREDICATE} ${projectClause}`;

    const [
      approvalResult,
      questionResult,
      blockedResult,
      staleTicketResult,
      ciResult,
      mergeResult,
      externalResult,
      staleRunResult,
      errorRunResult,
      budgetResult,
      autonomyResult,
      sampleResult,
    ] = await Promise.all([
      pool.query(
        `SELECT a.id AS approval_id, a.created_at, a.ticket_id,
                t.title AS ticket_title, t.project_id, p.name AS project_name
         FROM approval_requests a
         JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
         JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
         WHERE a.status = 'pending' AND ${scopedWhere}
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT q.id AS question_id, q.kind, q.run_id, q.created_at,
                q.ticket_id, q.project_id, t.title AS ticket_title, p.name AS project_name
         FROM ticket_questions q
         JOIN tickets t ON t.id = q.ticket_id AND t.deleted_at IS NULL
         JOIN projects p ON p.id = q.project_id AND p.deleted_at IS NULL
         WHERE q.status = 'pending' AND ${scopedWhere}
         ORDER BY q.created_at DESC, q.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT t.id AS ticket_id, t.project_id, t.title AS ticket_title,
                t.updated_at, p.name AS project_name
         FROM tickets t
         JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
         WHERE t.deleted_at IS NULL AND t.phase = 'blocked' AND ${scopedWhere}
         ORDER BY t.updated_at DESC, t.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT t.id AS ticket_id, t.project_id, t.title AS ticket_title,
                t.updated_at, p.name AS project_name
         FROM tickets t
         JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
         WHERE t.deleted_at IS NULL
           AND t.phase IN ('in_progress', 'review')
           AND t.updated_at < NOW() - INTERVAL '24 hours'
           AND ${scopedWhere}
         ORDER BY t.updated_at DESC, t.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT b.id AS build_id, b.project_id, b.ticket_id, b.check_name,
                b.status, b.updated_at, t.title AS ticket_title, p.name AS project_name,
                (
                  COALESCE(c.required_check, FALSE)
                  OR EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements_text(
                      COALESCE(p.merge_checks_required, '[]'::jsonb)
                    ) AS req(name)
                    WHERE req.name = b.check_name
                  )
                ) AS required_check
         FROM ci_builds b
         LEFT JOIN tickets t ON t.id = b.ticket_id
         JOIN projects p ON p.id = b.project_id AND p.deleted_at IS NULL
         LEFT JOIN project_ci_configs c
           ON c.project_id = b.project_id
          AND c.enabled = TRUE
          AND c.check_name = b.check_name
         WHERE b.status IN ('failure', 'error')
           AND b.updated_at >= NOW() - INTERVAL '7 days'
           AND ${scopedWhere}
         ORDER BY b.updated_at DESC, b.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT m.id AS queue_id, m.project_id, m.ticket_id, m.status,
                m.error_code, m.checks, m.next_attempt_at, m.enqueued_at, m.updated_at,
                t.title AS ticket_title, p.name AS project_name
         FROM merge_queue m
         JOIN tickets t ON t.id = m.ticket_id
         JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
         WHERE (
           (m.status = 'failed' AND m.updated_at >= NOW() - INTERVAL '7 days')
           OR (
             m.status = 'merging'
             AND m.updated_at < NOW() - make_interval(secs => $5)
           )
           OR (
             m.status = 'queued'
             AND COALESCE(m.next_attempt_at, m.enqueued_at) < NOW() - make_interval(secs => $5)
           )
         )
           AND ${scopedWhere}
         ORDER BY m.updated_at DESC, m.id DESC
         LIMIT $4`,
        [...params, leaseSeconds]
      ),
      pool.query(
        `SELECT t.id AS ticket_id, t.project_id, t.title AS ticket_title,
                t.updated_at, p.name AS project_name
         FROM tickets t
         JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
         WHERE t.deleted_at IS NULL AND t.external_merge = TRUE AND ${scopedWhere}
         ORDER BY t.updated_at DESC, t.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT r.id AS run_id, r.ticket_id, COALESCE(r.project_id, t.project_id) AS project_id,
                r.status, r.heartbeat_at, t.title AS ticket_title, p.name AS project_name
         FROM harness_runs r
         JOIN tickets t ON t.id = r.ticket_id
         JOIN projects p ON p.id = COALESCE(r.project_id, t.project_id)
           AND p.deleted_at IS NULL
         WHERE r.status = 'running'
           AND r.heartbeat_at < NOW() - INTERVAL '15 minutes'
           AND ${scopedWhere}
         ORDER BY r.heartbeat_at DESC, r.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT r.id AS run_id, r.ticket_id, COALESCE(r.project_id, t.project_id) AS project_id,
                r.status, COALESCE(r.finished_at, r.started_at) AS updated_at,
                t.title AS ticket_title, p.name AS project_name
         FROM harness_runs r
         JOIN tickets t ON t.id = r.ticket_id
         JOIN projects p ON p.id = COALESCE(r.project_id, t.project_id)
           AND p.deleted_at IS NULL
         WHERE r.status IN ('failed', 'dead_letter', 'budget_exceeded')
           AND COALESCE(r.finished_at, r.started_at) >= NOW() - INTERVAL '7 days'
           AND ${scopedWhere}
         ORDER BY COALESCE(r.finished_at, r.started_at) DESC, r.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT p.id AS project_id, p.name AS project_name,
                COALESCE(u.spend_usd, 0) AS spend_usd,
                COALESCE(bp.daily_cost_usd, $6) AS cap_usd,
                COALESCE(bp.warn_ratio, $5) AS warn_ratio,
                COALESCE(bp.updated_at, p.updated_at, p.created_at) AS created_at
         FROM projects p
         LEFT JOIN (
           SELECT hu.project_id, SUM(hu.cost_usd) AS spend_usd
           FROM harness_usage hu
           WHERE hu.created_at >= date_trunc('day', NOW())
           GROUP BY hu.project_id
         ) u ON u.project_id = p.id
         LEFT JOIN harness_budget_policies bp
           ON bp.project_id = p.id AND bp.scope = 'project'
         WHERE p.deleted_at IS NULL
           AND COALESCE(bp.daily_cost_usd, $6) > 0
           AND COALESCE(u.spend_usd, 0) >= COALESCE(bp.daily_cost_usd, $6) * COALESCE(bp.warn_ratio, $5)
           AND ${scopedWhere}
         ORDER BY COALESCE(u.spend_usd, 0) / NULLIF(COALESCE(bp.daily_cost_usd, $6), 0) DESC,
                  p.id DESC
         LIMIT $4`,
        [...params, DEFAULT_WARN_RATIO, defaultCap]
      ),
      pool.query(
        `SELECT p.id AS project_id, p.name AS project_name,
                COALESCE(pol.mode, 'off') AS mode,
                COALESCE(pol.kill_switch, FALSE) AS project_kill_switch,
                COALESCE(ctrl.kill_switch, FALSE) AS global_kill_switch,
                EXISTS (
                  SELECT 1 FROM harness_kill_switches k
                  WHERE k.enabled = TRUE AND k.scope = 'global'
                ) AS harness_global_kill_switch,
                EXISTS (
                  SELECT 1 FROM harness_kill_switches k
                  WHERE k.enabled = TRUE AND k.scope = 'project' AND k.project_id = p.id
                ) AS harness_project_kill_switch,
                COALESCE(ctrl.rollout_stage, 'off') AS rollout_stage,
                EXISTS (
                  SELECT 1 FROM autonomy_canary_projects cp
                  WHERE cp.project_id = p.id
                ) AS canary_project,
                (
                  SELECT COUNT(DISTINCT e.kind)::int
                  FROM autonomy_canary_evidence e
                  WHERE e.status = 'active'
                    AND e.expires_at > NOW()
                    AND (e.project_id = p.id OR e.project_id IS NULL)
                ) AS evidence_kinds,
                COALESCE(pol.updated_at, p.updated_at, p.created_at) AS created_at
         FROM projects p
         LEFT JOIN project_autonomy_policies pol ON pol.project_id = p.id
         LEFT JOIN autonomy_global_control ctrl ON ctrl.id = TRUE
         WHERE p.deleted_at IS NULL AND ${scopedWhere}
         ORDER BY p.id DESC
         LIMIT $4`,
        params
      ),
      pool.query(
        `SELECT s.id AS sample_id, s.project_id, s.ticket_id, s.risk_tier,
                s.policy_template, s.selected_at, s.expires_at, s.evidence,
                p.owner_id AS project_owner_id,
                t.title AS ticket_title, p.name AS project_name
         FROM autonomy_sample_reviews s
         JOIN tickets t ON t.id = s.ticket_id AND t.deleted_at IS NULL
         JOIN projects p ON p.id = s.project_id AND p.deleted_at IS NULL
         WHERE s.status = 'pending'
           AND s.expires_at > NOW()
           AND ${scopedWhere}
         ORDER BY s.selected_at DESC, s.id DESC
         LIMIT $4`,
        params
      ),
    ]);

    const items = [];

    for (const row of approvalResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = Number(row.ticket_id);
      items.push(buildAttentionItem({
        id: `approval:${row.approval_id}`,
        type: 'approval_pending',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        approvalId: row.approval_id,
        severity: 'high',
        title: 'Approval requested',
        summary: `${row.project_name || `Project ${projectIdValue}`} · Ticket #${ticketId}: ${row.ticket_title || 'Approval pending'}`,
        createdAt: row.created_at,
        link: linkForTicket(projectIdValue, ticketId),
        action: { type: 'approval', actions: ['approve', 'reject'] },
      }));
    }

    for (const row of questionResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = Number(row.ticket_id);
      const kind = row.kind || 'question';
      const severity = kind === 'permission' || kind === 'doom_loop' ? 'high' : 'normal';
      items.push(buildAttentionItem({
        id: `question:${row.question_id}`,
        type: 'question_pending',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        runId: row.run_id,
        questionId: row.question_id,
        severity,
        title: 'Human question pending',
        summary: `${row.project_name || `Project ${projectIdValue}`} · Ticket #${ticketId}: ${kind.replace('_', ' ')} question awaiting a human decision`,
        createdAt: row.created_at,
        link: linkForRun(projectIdValue, row.run_id, ticketId),
        action: {
          type: 'question',
          questionKind: kind,
          actions: questionActions(kind),
        },
      }));
    }

    for (const row of blockedResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = Number(row.ticket_id);
      items.push(buildAttentionItem({
        id: `ticket_blocked:${ticketId}`,
        type: 'ticket_blocked',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        severity: 'high',
        title: 'Ticket blocked',
        summary: `${row.project_name || `Project ${projectIdValue}`} · Ticket #${ticketId}: ${row.ticket_title || 'Blocked ticket'}`,
        createdAt: row.updated_at,
        link: linkForTicket(projectIdValue, ticketId),
      }));
    }

    for (const row of staleTicketResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = Number(row.ticket_id);
      items.push(buildAttentionItem({
        id: `ticket_stale:${ticketId}`,
        type: 'ticket_stale',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        severity: 'normal',
        title: 'Ticket appears stale',
        summary: `${row.project_name || `Project ${projectIdValue}`} · Ticket #${ticketId} has no recent update: ${row.ticket_title || 'Open ticket'}`,
        createdAt: row.updated_at,
        link: linkForTicket(projectIdValue, ticketId),
      }));
    }

    for (const row of ciResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = row.ticket_id == null ? null : Number(row.ticket_id);
      const checkName = cleanText(row.check_name || 'CI', 80);
      const requiredCheck = row.required_check === true;
      items.push(buildAttentionItem({
        id: `ci:${row.build_id}`,
        type: requiredCheck ? 'check_failure' : 'ci_failure',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        severity: 'high',
        title: requiredCheck ? 'Required check failed' : 'CI build failed',
        summary: `${row.project_name || `Project ${projectIdValue}`} · ${checkName} ${requiredCheck ? 'required check failed' : 'failed'}${ticketId ? ` for ticket #${ticketId}` : ''}`,
        createdAt: row.updated_at,
        link: ticketId
          ? linkForTicket(projectIdValue, ticketId)
          : `/projects/${projectIdValue}/tickets`,
      }));
    }

    for (const row of mergeResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = Number(row.ticket_id);
      const projectName = row.project_name || `Project ${projectIdValue}`;
      const status = String(row.status || 'failed').toLowerCase();
      const staleActive = status === 'queued' || status === 'merging';
      const checkFailure = isMergeCheckFailure(row);
      const conflict = !staleActive && !checkFailure && /conflict/i.test(String(row.error_code || ''));
      let type = 'merge_queue_failed';
      let title = 'Merge failed';
      let summary = `${projectName} · Ticket #${ticketId}: merge queue entry failed`;
      if (staleActive) {
        title = 'Merge queue entry stale';
        summary = `${projectName} · Ticket #${ticketId}: ${status} entry is stale`;
      } else if (checkFailure) {
        type = 'check_failure';
        const checks = parseJsonObject(row.checks);
        const reason = cleanText(checks?.reason || 'checks not green', 80);
        title = 'Required check failed';
        summary = `${projectName} · Ticket #${ticketId}: required checks not green (${reason})`;
      } else if (conflict) {
        type = 'merge_conflict';
        title = 'Merge conflict';
        summary = `${projectName} · Ticket #${ticketId}: merge has a conflict`;
      }
      const createdAt = staleActive
        ? (row.next_attempt_at || row.enqueued_at || row.updated_at)
        : row.updated_at;
      items.push(buildAttentionItem({
        id: `merge_queue:${row.queue_id}`,
        type,
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        severity: 'high',
        title,
        summary,
        createdAt,
        link: linkForTicket(projectIdValue, ticketId),
      }));
    }

    for (const row of externalResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = Number(row.ticket_id);
      items.push(buildAttentionItem({
        id: `external_merge:${ticketId}`,
        type: 'external_merge_reconciled',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        severity: 'info',
        title: 'Merged externally',
        summary: `${row.project_name || `Project ${projectIdValue}`} · Ticket #${ticketId}: This was merged externally.`,
        createdAt: row.updated_at,
        link: linkForTicket(projectIdValue, ticketId),
      }));
    }

    for (const row of staleRunResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = row.ticket_id == null ? null : Number(row.ticket_id);
      items.push(buildAttentionItem({
        id: `run_stale:${row.run_id}`,
        type: 'run_stale',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        runId: row.run_id,
        severity: 'high',
        title: 'Harness run stale',
        summary: `${row.project_name || `Project ${projectIdValue}`} · Run has not reported a heartbeat recently${ticketId ? ` for ticket #${ticketId}` : ''}`,
        createdAt: row.heartbeat_at,
        link: linkForRun(projectIdValue, row.run_id, ticketId),
      }));
    }

    for (const row of errorRunResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = row.ticket_id == null ? null : Number(row.ticket_id);
      items.push(buildAttentionItem({
        id: `run_error:${row.run_id}`,
        type: 'run_error',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        runId: row.run_id,
        severity: 'high',
        title: 'Harness run failed',
        summary: `${row.project_name || `Project ${projectIdValue}`} · Run ended as ${row.status || 'failed'}${ticketId ? ` for ticket #${ticketId}` : ''}`,
        createdAt: row.updated_at,
        link: linkForRun(projectIdValue, row.run_id, ticketId),
      }));
    }

    for (const row of budgetResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const spend = roundUsd(row.spend_usd);
      const capCandidate = row.cap_usd === null || row.cap_usd === undefined
        ? defaultCap
        : row.cap_usd;
      const cap = roundUsd(capCandidate);
      if (!(cap > 0)) continue;
      const ratio = spend / cap;
      const warnRatio = toNumber(row.warn_ratio, DEFAULT_WARN_RATIO);
      if (ratio < warnRatio) continue;
      const exceeded = ratio >= 1;
      items.push(buildAttentionItem({
        id: `budget:${projectIdValue}`,
        type: 'budget_alert',
        projectId: projectIdValue,
        projectName: row.project_name,
        severity: exceeded ? 'critical' : 'high',
        title: exceeded ? 'Daily budget exceeded' : 'Daily budget warning',
        summary: `${row.project_name || `Project ${projectIdValue}`}: $${spend.toFixed(2)} of $${cap.toFixed(2)} daily budget used`,
        createdAt: row.created_at,
        link: `/projects/${projectIdValue}/harness`,
      }));
    }

    for (const row of autonomyResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const projectName = row.project_name || `Project ${projectIdValue}`;
      const mode = row.mode || 'off';
      const rolloutStage = row.rollout_stage || 'off';
      const killedBy = killSwitchSources(row, envKilled);
      if (killedBy.length > 0) {
        items.push(buildAttentionItem({
          id: `kill_switch:${projectIdValue}`,
          type: 'kill_switch',
          projectId: projectIdValue,
          projectName: row.project_name,
          severity: 'critical',
          title: 'Kill switch active',
          summary: `${projectName}: active kill switches: ${killedBy.join(', ')}`,
          createdAt: row.created_at,
          link: `/projects/${projectIdValue}/tickets`,
        }));
      }
      const canaryMode = mode === 'auto_approve' || mode === 'auto_merge_low_risk';
      const evidenceKinds = toNumber(row.evidence_kinds, 0);
      const canary = canaryReadiness(
        mode, rolloutStage, Boolean(row.canary_project), evidenceKinds);
      if (canaryMode && !canary.ready) {
        items.push(buildAttentionItem({
          id: `canary_not_ready:${projectIdValue}`,
          type: 'canary_not_ready',
          projectId: projectIdValue,
          projectName: row.project_name,
          severity: 'high',
          title: 'Canary prerequisites not ready',
          summary: `${projectName}: ${mode} is configured but prerequisites are incomplete (need ${canary.requiredStage} rollout stage, allowlist and current evidence)`,
          createdAt: row.created_at,
          link: `/projects/${projectIdValue}/tickets`,
        }));
      }
    }

    for (const row of sampleResult.rows || []) {
      const projectIdValue = Number(row.project_id);
      const ticketId = Number(row.ticket_id);
      const projectName = row.project_name || `Project ${projectIdValue}`;
      const riskTier = cleanText(row.risk_tier || 'unknown', 20);
      const template = cleanText(row.policy_template || 'template', 40);
      const canReview = actor.superAdmin
        || String(row.project_owner_id) === String(actor.userId);
      items.push(buildAttentionItem({
        id: `autonomy_sample:${row.sample_id}`,
        type: 'autonomy_sample_pending',
        projectId: projectIdValue,
        projectName: row.project_name,
        ticketId,
        sampleId: row.sample_id,
        evidence: curateSampleEvidence(row.evidence),
        severity: 'high',
        title: 'Autonomy sample review',
        summary: `${projectName} · Ticket #${ticketId}: ${riskTier} risk sample (${template}) requires human confirmation or veto`,
        createdAt: row.selected_at,
        link: linkForTicket(projectIdValue, ticketId),
        action: {
          type: 'autonomy_sample',
          sampleId: row.sample_id,
          actions: canReview ? ['confirm', 'veto'] : [],
        },
      }));
    }

    const seen = new Map();
    for (const item of items) {
      if (!seen.has(item.id)) seen.set(item.id, item);
    }

    const itemIds = [...seen.keys()];
    if (itemIds.length > 0) {
      const stateResult = await pool.query(
        `SELECT attention_id, project_id, state, updated_at
           FROM portfolio_attention_states
          WHERE user_id = $1 AND attention_id = ANY($2::text[])`,
        [actor.userId, itemIds]
      );
      const statesByKey = new Map();
      for (const row of Array.isArray(stateResult.rows) ? stateResult.rows : []) {
        const key = `${Number(row.project_id)}:${row.attention_id}`;
        statesByKey.set(key, row);
      }
      for (const item of seen.values()) {
        const stateRow = statesByKey.get(`${item.projectId}:${item.id}`);
        if (stateRow) {
          item.state = stateRow.state;
          item.stateUpdatedAt = isoDate(stateRow.updated_at);
        }
      }
    }

    let filtered = [...seen.values()].filter((item) => (
      (projectId === null || item.projectId === projectId)
      && (typeFilter === null || item.type === typeFilter)
      && (severityFilter === null || item.severity === severityFilter)
      && matchesStateFilter(item.state, stateFilter)
    ));
    filtered.sort((a, b) => {
      const severityDiff = (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
      if (severityDiff !== 0) return severityDiff;
      const aTime = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bTime = b.createdAt ? Date.parse(b.createdAt) : 0;
      if (Number.isFinite(bTime) && Number.isFinite(aTime) && bTime !== aTime) {
        return bTime - aTime;
      }
      return a.id.localeCompare(b.id);
    });

    const pageItems = filtered.slice(offset, offset + limit);
    const hasMore = filtered.length > offset + limit;
    return {
      items: pageItems,
      page: {
        limit,
        hasMore,
        nextCursor: hasMore ? encodeCursor(offset + limit) : null,
      },
    };
  }

  async setAttentionState(user, input = {}) {
    const actor = requireHumanActor(user);
    const { itemId, itemType } = parseAttentionItemId(input.itemId);
    const projectId = parsePositiveId(input.projectId, 'projectId');
    const state = parseAttentionStateValue(input.state);
    await this.assertVisibleProject(actor, projectId);

    const result = await pool.query(
      `INSERT INTO portfolio_attention_states
         (user_id, attention_id, project_id, item_type, state, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
       ON CONFLICT (user_id, attention_id) DO UPDATE
         SET project_id = EXCLUDED.project_id,
             item_type = EXCLUDED.item_type,
             state = EXCLUDED.state,
             updated_at = CASE
               WHEN portfolio_attention_states.state IS DISTINCT FROM EXCLUDED.state
                 OR portfolio_attention_states.project_id IS DISTINCT FROM EXCLUDED.project_id
                 OR portfolio_attention_states.item_type IS DISTINCT FROM EXCLUDED.item_type
               THEN NOW()
               ELSE portfolio_attention_states.updated_at
             END
       RETURNING attention_id, project_id, item_type, state, created_at, updated_at`,
      [actor.userId, itemId, projectId, itemType, state]
    );
    const row = (result.rows || [])[0];
    if (!row) throw new ValidationError('Could not update attention state');
    return { state: mapStateRow(row) };
  }

  async listAttentionStates(user, filters = {}) {
    const actor = requireHumanActor(user);
    const projectId = parseOptionalProjectId(filters.projectId);
    if (projectId !== null) {
      await this.assertVisibleProject(actor, projectId);
    }
    const params = [actor.superAdmin, actor.userId];
    let projectClause = '';
    if (projectId !== null) {
      params.push(projectId);
      projectClause = `AND s.project_id = $${params.length}`;
    }
    params.push(DEFAULT_MAX_STATES);
    const result = await pool.query(
      `SELECT s.attention_id, s.project_id, s.item_type, s.state,
              s.created_at, s.updated_at
         FROM portfolio_attention_states s
         JOIN projects p ON p.id = s.project_id AND p.deleted_at IS NULL
        WHERE s.user_id = $2
          AND ${VISIBILITY_PREDICATE}
          ${projectClause}
        ORDER BY s.updated_at DESC, s.attention_id ASC
        LIMIT $${params.length}`,
      params
    );
    return {
      states: (result.rows || []).map(mapStateRow),
      limit: DEFAULT_MAX_STATES,
    };
  }

  async listSavedViews(user) {
    const actor = requireHumanActor(user);
    const result = await pool.query(
      `SELECT id, name, filters, created_at, updated_at
         FROM portfolio_saved_views
        WHERE user_id = $1
        ORDER BY updated_at DESC, name ASC
        LIMIT $2`,
      [actor.userId, maxSavedViews()]
    );
    return { views: (result.rows || []).map(mapViewRow) };
  }

  async saveView(user, input = {}) {
    const actor = requireHumanActor(user);
    const name = parseViewName(input.name);
    const filters = parseSavedViewFilters(input.filters);
    if (filters.projectId !== undefined) {
      await this.assertVisibleProject(actor, filters.projectId);
    }

    const limit = maxSavedViews();
    const existing = await pool.query(
      `SELECT id FROM portfolio_saved_views WHERE user_id = $1 AND name = $2 LIMIT 1`,
      [actor.userId, name]
    );
    if ((existing.rows || []).length === 0) {
      const countResult = await pool.query(
        `SELECT COUNT(*)::int AS count FROM portfolio_saved_views WHERE user_id = $1`,
        [actor.userId]
      );
      const count = Number((countResult.rows || [])[0]?.count || 0);
      if (count >= limit) {
        throw new ConflictError(`Saved view limit reached (${limit})`);
      }
    }

    const result = await pool.query(
      `INSERT INTO portfolio_saved_views (user_id, name, filters, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW(), NOW())
       ON CONFLICT (user_id, name) DO UPDATE
         SET filters = EXCLUDED.filters,
             updated_at = CASE
               WHEN portfolio_saved_views.filters IS DISTINCT FROM EXCLUDED.filters
               THEN NOW()
               ELSE portfolio_saved_views.updated_at
             END
       RETURNING id, name, filters, created_at, updated_at`,
      [actor.userId, name, JSON.stringify(filters)]
    );
    const row = (result.rows || [])[0];
    if (!row) throw new ValidationError('Could not save view');
    return { view: mapViewRow(row) };
  }

  async deleteView(user, id) {
    const actor = requireHumanActor(user);
    const viewId = String(id || '').trim();
    if (!UUID_PATTERN.test(viewId)) {
      throw new ValidationError('view id is invalid');
    }
    const result = await pool.query(
      `DELETE FROM portfolio_saved_views WHERE id = $1 AND user_id = $2 RETURNING id`,
      [viewId, actor.userId]
    );
    return { id: viewId, deleted: (result.rows || []).length > 0 };
  }
}

module.exports = new PortfolioService();
module.exports.PortfolioService = PortfolioService;
module.exports.ATTENTION_TYPES = ATTENTION_TYPES;
module.exports.encodeCursor = encodeCursor;
module.exports.ATTENTION_STATE_VALUES = ATTENTION_STATE_VALUES;
module.exports.ATTENTION_STATE_FILTERS = ATTENTION_STATE_FILTERS;
