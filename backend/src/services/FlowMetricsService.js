const fs = require('fs');
const { pool } = require('../db');
const { redactText } = require('../utils/harnessRedaction');
const { ValidationError } = require('../errors/HttpError');

/**
 * fg-46 Phase 0: read-only flow and harness observability.
 *
 * The service is deliberately framework-free and uses plain SQL queries with
 * an injectable DB seam. Stage classification lives only in deriveStage() in
 * JavaScript; SQL never re-derives stages. Optional tables degrade to null
 * instead of failing the whole view.
 */

const SCAN_PAGE_SIZE = 2000;
const DEFAULT_MAX_SCAN_TICKETS = 50000;
const DEFAULT_WINDOW = '7d';
const WINDOWS = Object.freeze({
  '24h': 24 * 60 * 60,
  '7d': 7 * 24 * 60 * 60,
  '30d': 30 * 24 * 60 * 60,
  '90d': 90 * 24 * 60 * 60,
});
const WINDOW_KEYS = Object.freeze(Object.keys(WINDOWS));
const SUMMARY_STAGES = Object.freeze([
  'backlog',
  'planning',
  'ready',
  'in_progress',
  'review',
  'human_approval',
  'done',
]);
const CANONICAL_STAGES = Object.freeze([
  'backlog',
  'planning',
  'ready',
  'assigned',
  'in_progress',
  'review',
  'human_approval',
  'done',
]);
const PLANNING_STATUSES = new Set(['template_selected', 'in_progress', 'review']);
const PLANNING_PHASES = new Set(['planning', 'plan_approved']);
const ACTIVE_STAGES = new Set([
  'planning',
  'ready',
  'assigned',
  'in_progress',
  'review',
  'human_approval',
]);

function envInt(name, fallback) {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function finiteNumber(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function roundNumber(value, digits = 4) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function ratio(numerator, denominator) {
  const top = finiteNumber(numerator, 0);
  const bottom = finiteNumber(denominator, 0);
  if (!(bottom > 0)) return null;
  return roundNumber(top / bottom);
}

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function canonicalStage(value) {
  return CANONICAL_STAGES.includes(value) ? value : 'backlog';
}

function deriveStageDetail(ticket, latestApproval = null, now = new Date()) {
  const row = ticket || {};
  const status = row.status || 'backlog';
  const pendingApproval = latestApproval === true
    || (latestApproval && (
      latestApproval.status === 'pending'
      || latestApproval.has_pending_approval === true
      || latestApproval.pending === true
    ))
    || row.has_pending_approval === true
    || row.hasPendingApproval === true;

  // Rule 1: status=done is terminal and wins over stale phase/approval state.
  if (status === 'done') {
    const merged = row.pr_state === 'merged' || row.prState === 'merged';
    return { stage: 'done', substate: merged ? 'merged' : null };
  }

  // Rule 2: review/fix loop substate stays in_progress even if review data is stale.
  const reviewState = row.review_state ?? row.reviewState;
  if (reviewState === 'changes_requested' || reviewState === 'fixing') {
    return { stage: 'in_progress', substate: 'fix' };
  }

  // Rule 3: a pending approval request separates human_approval from review.
  if (pendingApproval) {
    return { stage: 'human_approval', substate: null };
  }

  // Rules 4-5: status is the source of truth for active work.
  if (status === 'review') return { stage: 'review', substate: null };
  if (status === 'in_progress') return { stage: 'in_progress', substate: null };

  if (status === 'backlog') {
    // Rule 6: assigned work in backlog is waiting for the worker to start.
    const assignedRuntime = row.assigned_runtime_id ?? row.assignedRuntimeId;
    if (assignedRuntime !== null && assignedRuntime !== undefined && assignedRuntime !== '') {
      return { stage: 'assigned', substate: null };
    }

    // Rule 7: ready_at is the fg-45 cache; an expired waiver no longer counts.
    const readyAt = toDate(row.ready_at ?? row.readyAt);
    const overrideExpires = toDate(
      row.readiness_override_expires_at ?? row.readinessOverrideExpiresAt
    );
    const overrideActive = overrideExpires === null
      || overrideExpires.getTime() > now.getTime();
    if (readyAt && overrideActive) {
      return {
        stage: 'ready',
        substate: row.readiness_override_expires_at || row.readinessOverrideExpiresAt
          ? 'waiver'
          : null,
      };
    }

    // Rule 8: plan approved but readiness not yet satisfied is still planning.
    const planApprovedAt = toDate(row.plan_approved_at ?? row.planApprovedAt);
    if (planApprovedAt) {
      return { stage: 'planning', substate: 'approval_recorded' };
    }

    // Rule 9: planning status/phase only tie-breaks backlog tickets.
    const planningStatus = row.planning_status ?? row.planningStatus ?? 'not_started';
    const phase = row.phase || 'draft';
    if (PLANNING_STATUSES.has(planningStatus) || PLANNING_PHASES.has(phase)) {
      return { stage: 'planning', substate: null };
    }

    // Rule 10.
    return { stage: 'backlog', substate: null };
  }

  // Unknown status values stay visible as backlog rather than disappearing.
  return { stage: 'backlog', substate: null };
}

function deriveStage(ticket, latestApproval = null, now = new Date()) {
  return deriveStageDetail(ticket, latestApproval, now).stage;
}

function percentile(values, quantile) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = values
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return Math.round(sorted[0]);
  const position = (sorted.length - 1) * quantile;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  const value = sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
  return Math.round(value);
}

function isUndefinedTable(error) {
  if (!error) return false;
  if (error.code === '42P01' || error.code === '42703') return true;
  const message = String(error.message || '');
  return /relation .* does not exist/i.test(message)
    || /column .* does not exist/i.test(message);
}

function safeLabel(value, maxLength = 120) {
  if (value === null || value === undefined || value === '') return 'unknown';
  const redacted = redactText(String(value)).replace(/\s+/g, ' ').trim();
  if (!redacted) return 'unknown';
  return redacted.slice(0, maxLength);
}

function safeCode(value) {
  const text = value === null || value === undefined ? '' : String(value).trim();
  if (!/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(text)) return 'unknown';
  return text;
}

function parseWindow(value) {
  const key = value === undefined || value === null || value === ''
    ? DEFAULT_WINDOW
    : String(value);
  if (!Object.prototype.hasOwnProperty.call(WINDOWS, key)) {
    throw new ValidationError(`window must be one of: ${WINDOW_KEYS.join(', ')}`);
  }
  return { key, seconds: WINDOWS[key] };
}

function normalizeProjectId(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError('projectId must be a positive integer');
  }
  return parsed;
}

function defaultStatfs() {
  if (typeof fs.statfsSync !== 'function') return null;
  const target = process.env.FLOW_STORAGE_PATH
    || process.env.GIT_LOCAL_ROOT
    || '/';
  return fs.statfsSync(target);
}

function defaultCacheTtlMs() {
  const raw = process.env.FLOW_CACHE_TTL_SECONDS;
  if (raw === undefined || raw === null || raw === '') return 30_000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 30_000;
  return Math.floor(parsed * 1000);
}

class FlowMetricsService {
  constructor({
    db = pool,
    now = () => new Date(),
    statfs = defaultStatfs,
    cacheTtlMs = defaultCacheTtlMs(),
    pageSize = SCAN_PAGE_SIZE,
  } = {}) {
    this.db = db;
    this.now = now;
    this.statfs = statfs;
    const parsedPageSize = Number(pageSize);
    this.pageSize = Number.isInteger(parsedPageSize) && parsedPageSize > 0
      ? Math.min(5000, parsedPageSize)
      : SCAN_PAGE_SIZE;
    this.cacheTtlMs = Number.isFinite(Number(cacheTtlMs))
      ? Math.max(0, Number(cacheTtlMs))
      : 0;
    this.cache = new Map();
  }

  clearCache() {
    this.cache.clear();
  }

  async optional(fn) {
    try {
      return await fn();
    } catch (error) {
      if (isUndefinedTable(error)) return null;
      throw error;
    }
  }

  async getFlowMetrics({ projectId = null, window = DEFAULT_WINDOW } = {}) {
    const normalizedProjectId = normalizeProjectId(projectId);
    const parsedWindow = parseWindow(window);
    const cacheKey = `${normalizedProjectId === null ? 'global' : normalizedProjectId}:${parsedWindow.key}`;
    const now = this.now();
    if (this.cacheTtlMs > 0) {
      const cached = this.cache.get(cacheKey);
      if (cached && cached.expiresAt > now.getTime()) {
        return cached.payload;
      }
    }

    const payload = await this.compute({
      projectId: normalizedProjectId,
      windowKey: parsedWindow.key,
      windowSeconds: parsedWindow.seconds,
      now,
    });
    if (this.cacheTtlMs > 0) {
      this.cache.set(cacheKey, {
        expiresAt: now.getTime() + this.cacheTtlMs,
        payload,
      });
    }
    return payload;
  }

  async compute({ projectId, windowKey, windowSeconds, now }) {
    const since = new Date(now.getTime() - windowSeconds * 1000);
    const sinceIso = since.toISOString();
    const nowIso = now.toISOString();
    const sevenDaysAgo = new Date(now.getTime() - WINDOWS['7d'] * 1000);
    const maxScan = envInt('FLOW_MAX_SCAN_TICKETS', DEFAULT_MAX_SCAN_TICKETS);

    const scan = await this.scanTickets(projectId, maxScan);
    const mergeQueueKnown = await this.mergeQueueExists();
    const [
      mergeStats,
      provider,
      agents,
      review,
      qa,
      tasks,
      harness,
      readiness,
      storage,
      mergedTickets,
    ] = await Promise.all([
      mergeQueueKnown ? this.queryMergeStats(projectId, sinceIso, nowIso) : Promise.resolve(null),
      this.queryProvider(projectId, sinceIso),
      this.queryAgents(projectId),
      this.queryReview(projectId, sinceIso),
      this.queryQa(projectId, sinceIso),
      this.queryTasks(projectId, sinceIso),
      this.queryHarness(projectId, sinceIso),
      this.queryReadiness(projectId, sinceIso),
      this.queryStorage(),
      mergeQueueKnown
        ? this.queryMergedTicketTimestamps(projectId, scan.tickets)
        : Promise.resolve(new Map()),
    ]);

    const mergeKnown = Boolean(mergeQueueKnown && mergeStats);
    const stageAgg = this.aggregateStages(scan.tickets, now);
    const doneCounts = this.computeDoneCounts(
      scan.tickets,
      stageAgg.details,
      mergedTickets,
      now,
      sevenDaysAgo,
      windowSeconds
    );
    const stalePrs = mergeKnown
      ? this.computeStalePrs(scan.tickets, stageAgg.details, now)
      : null;
    const merge = mergeKnown
      ? {
          mergedCount: mergeStats.mergedCount,
          avgMergeTimeSeconds: mergeStats.avgMergeTimeSeconds,
          conflictCount: mergeStats.conflictCount,
          conflictRate: mergeStats.conflictRate,
          stalePrs,
          staleQueued: mergeStats.staleQueued,
          timeToApprovalSeconds: null,
        }
      : null;

    return {
      generatedAt: nowIso,
      projectId: projectId === null ? null : projectId,
      scope: projectId === null ? 'global' : 'project',
      window: windowKey,
      truncated: scan.truncated,
      sampleSize: scan.sampleSize,
      truncatedAt: scan.truncatedAt,
      ageBasis: 'updated_at',
      ageApproximate: true,
      stages: stageAgg.stages,
      stageSubstates: stageAgg.substates,
      wip: stageAgg.wip,
      doneLast7d: doneCounts.last7d,
      doneInWindow: doneCounts.window,
      donePerDay: doneCounts.perDay,
      doneApproximate: true,
      mergeKnown,
      merge,
      agents,
      providers: provider,
      review,
      harness,
      qa,
      judge: null,
      tasks,
      storage,
      readiness,
    };
  }

  buildTicketScope(projectId, alias = 't') {
    if (projectId === null) {
      return { sql: '', params: [] };
    }
    return { sql: ` AND ${alias}.project_id = $1`, params: [projectId] };
  }

  async scanTickets(projectId, maxScan) {
    const tickets = [];
    let cursor = 0;
    let truncated = false;
    let truncatedAt = null;

    while (tickets.length < maxScan) {
      const remaining = maxScan - tickets.length;
      // Request one extra probe row once the remaining budget fits in a page
      // so an exact-multiple cap still detects additional tickets.
      const limit = remaining <= this.pageSize
        ? remaining + 1
        : this.pageSize;
      const params = [cursor, limit];
      let where = 't.deleted_at IS NULL AND t.id > $1';
      if (projectId !== null) {
        params.push(projectId);
        where += ` AND t.project_id = $${params.length}`;
      }
      const result = await this.db.query(
        `SELECT t.id, t.project_id, t.status, t.phase, t.planning_status,
                t.ready_at, t.plan_approved_at, t.readiness_override_expires_at,
                t.assigned_runtime_id, t.review_state, t.pr_state,
                t.created_at, t.updated_at,
                (t.pr_url IS NOT NULL) AS has_pr,
                EXISTS (
                  SELECT 1 FROM approval_requests ar
                   WHERE ar.ticket_id = t.id AND ar.status = 'pending'
                ) AS has_pending_approval
           FROM tickets t
          WHERE ${where}
          ORDER BY t.id ASC
          LIMIT $2`,
        params
      );
      const rows = Array.isArray(result.rows) ? result.rows : [];
      if (rows.length === 0) break;

      const room = maxScan - tickets.length;
      if (rows.length > room) {
        truncated = true;
        truncatedAt = String(rows[room].id);
        tickets.push(...rows.slice(0, room));
        break;
      }
      tickets.push(...rows);
      cursor = rows[rows.length - 1].id;
      if (rows.length < limit) break;
    }

    return {
      tickets,
      truncated,
      sampleSize: tickets.length,
      truncatedAt,
    };
  }

  aggregateStages(tickets, now) {
    const buckets = new Map(SUMMARY_STAGES.map((stage) => [stage, {
      ages: [],
      oldest: null,
    }]));
    const counts = new Map(SUMMARY_STAGES.map((stage) => [stage, 0]));
    const substates = {
      assigned: 0,
      fixing: 0,
      approvalRecorded: 0,
      merged: 0,
    };
    const details = [];
    let wip = 0;

    for (const ticket of tickets) {
      const detail = deriveStageDetail(
        ticket,
        ticket.has_pending_approval ? { status: 'pending' } : null,
        now
      );
      details.push(detail);
      const canonical = canonicalStage(detail.stage);
      if (canonical === 'assigned') substates.assigned += 1;
      if (detail.substate === 'fix') substates.fixing += 1;
      if (detail.substate === 'approval_recorded') substates.approvalRecorded += 1;
      if (detail.substate === 'merged') substates.merged += 1;

      const summaryStage = canonical === 'assigned' ? 'in_progress' : canonical;
      counts.set(summaryStage, (counts.get(summaryStage) || 0) + 1);
      if (ACTIVE_STAGES.has(canonical)) wip += 1;

      const updatedAt = toDate(ticket.updated_at) || toDate(ticket.created_at);
      let ageSeconds = null;
      if (updatedAt) {
        ageSeconds = Math.max(0, Math.floor((now.getTime() - updatedAt.getTime()) / 1000));
        buckets.get(summaryStage).ages.push(ageSeconds);
        const oldest = buckets.get(summaryStage).oldest;
        if (!oldest || ageSeconds > oldest.ageSeconds) {
          buckets.get(summaryStage).oldest = {
            ticketId: String(ticket.id),
            ageSeconds,
            updatedAt: updatedAt.toISOString(),
          };
        }
      }
    }

    const stages = SUMMARY_STAGES.map((stage) => {
      const bucket = buckets.get(stage);
      return {
        stage,
        count: counts.get(stage) || 0,
        p50AgeSeconds: percentile(bucket.ages, 0.5),
        p95AgeSeconds: percentile(bucket.ages, 0.95),
        oldest: bucket.oldest,
      };
    });

    return { stages, substates, wip, details };
  }

  computeDoneCounts(tickets, details, mergedTickets, now, sevenDaysAgo, windowSeconds) {
    let windowCount = 0;
    let last7d = 0;
    const windowStart = new Date(now.getTime() - windowSeconds * 1000);
    for (let index = 0; index < tickets.length; index += 1) {
      const ticket = tickets[index];
      const detail = details[index];
      if (!detail || detail.stage !== 'done') continue;
      const mergedAt = mergedTickets.get(String(ticket.id)) || null;
      const doneAt = mergedAt || toDate(ticket.updated_at) || toDate(ticket.created_at);
      if (!doneAt) continue;
      if (doneAt.getTime() >= windowStart.getTime()) windowCount += 1;
      if (doneAt.getTime() >= sevenDaysAgo.getTime()) last7d += 1;
    }
    const seconds = Math.max(1, windowSeconds);
    const days = Math.max(1, seconds / (24 * 60 * 60));
    return {
      window: windowCount,
      last7d,
      perDay: roundNumber(windowCount / days, 2) || 0,
    };
  }

  computeStalePrs(tickets, details, now) {
    let stale = 0;
    for (let index = 0; index < tickets.length; index += 1) {
      const ticket = tickets[index];
      const detail = details[index];
      if (!detail || (detail.stage !== 'review' && detail.stage !== 'human_approval')) continue;
      if (!ticket.has_pr) continue;
      const updatedAt = toDate(ticket.updated_at) || toDate(ticket.created_at);
      if (updatedAt && now.getTime() - updatedAt.getTime() > 24 * 60 * 60 * 1000) {
        stale += 1;
      }
    }
    return stale;
  }

  async mergeQueueExists() {
    try {
      const result = await this.db.query(
        `SELECT to_regclass('public.merge_queue') IS NOT NULL AS exists`
      );
      const row = result.rows && result.rows[0];
      if (row && typeof row.exists === 'boolean') return row.exists;
      if (row && row.exists !== undefined) return row.exists === true || row.exists === 'true';
      return true;
    } catch (error) {
      if (isUndefinedTable(error)) return false;
      // If the probe is unsupported (for example a minimal test seam), let
      // the optional aggregate query decide instead of failing here.
      return true;
    }
  }

  async queryMergeStats(projectId, sinceIso, nowIso) {
    const params = [sinceIso];
    let where = 'q.enqueued_at >= $1';
    if (projectId !== null) {
      params.push(projectId);
      where += ` AND q.project_id = $${params.length}`;
    }
    const result = await this.optional(() => this.db.query(
      `SELECT COUNT(*) FILTER (WHERE q.status = 'merged')::int AS merged_count,
              AVG(EXTRACT(EPOCH FROM (q.merged_at - q.enqueued_at)))
                FILTER (WHERE q.status = 'merged' AND q.merged_at IS NOT NULL) AS avg_merge_seconds,
              COUNT(*) FILTER (WHERE q.status = 'failed')::int AS failed_count,
              COUNT(*) FILTER (WHERE q.status = 'failed' AND q.error_code = 'CONFLICT')::int AS conflict_count
         FROM merge_queue q
        WHERE ${where}`,
      params
    ));
    if (!result) return null;

    const staleParams = [nowIso];
    let staleWhere = `q.status IN ('queued', 'merging')
      AND q.enqueued_at < $1::timestamptz - INTERVAL '24 hours'`;
    if (projectId !== null) {
      staleParams.push(projectId);
      staleWhere += ` AND q.project_id = $${staleParams.length}`;
    }
    const staleResult = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS stale FROM merge_queue q WHERE ${staleWhere}`,
      staleParams
    ));
    const row = (result.rows && result.rows[0]) || {};
    const mergedCount = finiteNumber(row.merged_count, 0);
    const failedCount = finiteNumber(row.failed_count, 0);
    const conflictCount = finiteNumber(row.conflict_count, 0);
    const attempts = mergedCount + failedCount;
    return {
      mergedCount,
      avgMergeTimeSeconds: row.avg_merge_seconds === null || row.avg_merge_seconds === undefined
        ? null
        : Math.round(Number(row.avg_merge_seconds)),
      conflictCount,
      conflictRate: attempts > 0 ? roundNumber(conflictCount / attempts) : null,
      staleQueued: staleResult
        ? finiteNumber(staleResult.rows && staleResult.rows[0] && staleResult.rows[0].stale, 0)
        : null,
    };
  }

  async queryMergedTicketTimestamps(projectId, tickets) {
    const ids = tickets
      .filter((ticket) => ticket.status === 'done')
      .map((ticket) => String(ticket.id));
    const map = new Map();
    if (ids.length === 0) return map;
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const chunk = ids.slice(offset, offset + 1000);
      const params = [chunk];
      let sql = `SELECT q.ticket_id, q.merged_at
                   FROM merge_queue q
                  WHERE q.status = 'merged'
                    AND q.merged_at IS NOT NULL
                    AND q.ticket_id = ANY($1::bigint[])`;
      if (projectId !== null) {
        params.push(projectId);
        sql += ` AND q.project_id = $${params.length}`;
      }
      const result = await this.optional(() => this.db.query(sql, params));
      if (!result) continue;
      for (const row of result.rows || []) {
        const mergedAt = toDate(row.merged_at);
        if (mergedAt) map.set(String(row.ticket_id), mergedAt);
      }
    }
    return map;
  }

  async queryProvider(projectId, sinceIso) {
    const params = [sinceIso];
    let where = 'u.created_at >= $1';
    if (projectId !== null) {
      params.push(projectId);
      where += ` AND u.project_id = $${params.length}`;
    }
    const totals = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS requests,
              COALESCE(SUM(u.tokens_in), 0) AS input_tokens,
              COALESCE(SUM(u.tokens_out), 0) AS output_tokens,
              COALESCE(SUM(u.cost_usd), 0) AS cost_usd
         FROM usage_logs u
        WHERE ${where}`,
      params
    ));
    if (!totals) {
      return {
        tokens: null,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        requests: null,
        latency: null,
        errors: null,
        models: null,
      };
    }
    const row = (totals.rows && totals.rows[0]) || {};
    const inputTokens = finiteNumber(row.input_tokens, 0);
    const outputTokens = finiteNumber(row.output_tokens, 0);
    const modelResult = await this.optional(() => this.db.query(
      `SELECT u.model,
              COUNT(*)::int AS requests,
              COALESCE(SUM(u.tokens_in), 0) AS input_tokens,
              COALESCE(SUM(u.tokens_out), 0) AS output_tokens,
              COALESCE(SUM(u.cost_usd), 0) AS cost_usd
         FROM usage_logs u
        WHERE ${where}
        GROUP BY u.model
        ORDER BY cost_usd DESC, u.model ASC
        LIMIT 20`,
      params
    ));
    const models = modelResult
      ? (modelResult.rows || []).map((modelRow) => ({
          model: safeLabel(modelRow.model, 120),
          requests: finiteNumber(modelRow.requests, 0),
          inputTokens: finiteNumber(modelRow.input_tokens, 0),
          outputTokens: finiteNumber(modelRow.output_tokens, 0),
          costUsd: roundNumber(finiteNumber(modelRow.cost_usd, 0), 6) || 0,
        }))
      : null;
    return {
      tokens: inputTokens + outputTokens,
      inputTokens,
      outputTokens,
      costUsd: roundNumber(finiteNumber(row.cost_usd, 0), 6) || 0,
      requests: finiteNumber(row.requests, 0),
      latency: null,
      errors: null,
      models,
    };
  }

  async queryAgents(projectId) {
    const params = [];
    let where = `state IN ('running', 'queued', 'spawning')`;
    if (projectId !== null) {
      params.push(projectId);
      where += ` AND project_id = $${params.length}`;
    }
    const leaseResult = await this.optional(() => this.db.query(
      `SELECT COUNT(*) FILTER (WHERE state = 'running')::int AS busy,
              COUNT(*) FILTER (WHERE state IN ('queued', 'spawning'))::int AS starting
         FROM pool_leases
        WHERE ${where}`,
      params
    ));

    const capacityParams = [];
    let capacitySql = `SELECT COALESCE(SUM(r.concurrency), 0)::int AS capacity
                         FROM agent_runtimes r
                        WHERE r.status IN ('pending', 'running')`;
    if (projectId !== null) {
      capacityParams.push(projectId);
      capacitySql += ` AND EXISTS (
        SELECT 1 FROM agent_node_grants g
         WHERE g.node_id = r.node_id
           AND g.project_id = $1
           AND g.revoked_at IS NULL
      )`;
    }
    const capacityResult = await this.optional(() => this.db.query(
      capacitySql,
      capacityParams
    ));

    const leaseRow = (leaseResult && leaseResult.rows && leaseResult.rows[0]) || {};
    const busy = leaseResult ? finiteNumber(leaseRow.busy, 0) : null;
    const starting = leaseResult ? finiteNumber(leaseRow.starting, 0) : null;
    const capacity = capacityResult
      ? finiteNumber(capacityResult.rows && capacityResult.rows[0] && capacityResult.rows[0].capacity, 0)
      : null;
    const idle = busy !== null && starting !== null && capacity !== null
      ? Math.max(0, capacity - busy - starting)
      : null;
    return { busy, idle, starting, capacity };
  }

  async queryReview(projectId, sinceIso) {
    const params = [sinceIso];
    let projectFilter = '';
    if (projectId !== null) {
      params.push(projectId);
      projectFilter = ` AND t.project_id = $${params.length}`;
    }
    const attempts = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS rounds,
              COUNT(*) FILTER (WHERE a.verdict = 'request_changes')::int AS request_changes
         FROM ticket_review_attempts a
         JOIN tickets t ON t.id = a.ticket_id
        WHERE t.deleted_at IS NULL
          AND a.created_at >= $1${projectFilter}`,
      params
    ));
    const findings = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE f.severity = 'critical')::int AS critical,
              COUNT(*) FILTER (WHERE f.severity = 'warning')::int AS warning,
              COUNT(*) FILTER (WHERE f.severity = 'info')::int AS info
         FROM ticket_review_findings f
         JOIN ticket_review_attempts a ON a.id = f.attempt_id
         JOIN tickets t ON t.id = a.ticket_id
        WHERE t.deleted_at IS NULL
          AND f.created_at >= $1${projectFilter}`,
      params
    ));
    const fixes = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS fix_rounds,
              COUNT(*) FILTER (WHERE fr.state = 'escalated')::int AS escalations
         FROM ticket_fix_requests fr
         JOIN tickets t ON t.id = fr.ticket_id
        WHERE t.deleted_at IS NULL
          AND fr.created_at >= $1${projectFilter}`,
      params
    ));
    const attemptRow = (attempts && attempts.rows && attempts.rows[0]) || {};
    const findingRow = (findings && findings.rows && findings.rows[0]) || {};
    const fixRow = (fixes && fixes.rows && fixes.rows[0]) || {};
    const rounds = attempts ? finiteNumber(attemptRow.rounds, 0) : null;
    const requestChanges = attempts ? finiteNumber(attemptRow.request_changes, 0) : null;
    return {
      rounds,
      requestChanges,
      requestChangesRate: attempts ? ratio(requestChanges, rounds) : null,
      findings: findings ? finiteNumber(findingRow.total, 0) : null,
      findingsBySeverity: findings
        ? {
            critical: finiteNumber(findingRow.critical, 0),
            warning: finiteNumber(findingRow.warning, 0),
            info: finiteNumber(findingRow.info, 0),
          }
        : null,
      fixRounds: fixes ? finiteNumber(fixRow.fix_rounds, 0) : null,
      escalations: fixes ? finiteNumber(fixRow.escalations, 0) : null,
    };
  }

  async queryQa(projectId, sinceIso) {
    const params = [sinceIso];
    let projectFilter = '';
    if (projectId !== null) {
      params.push(projectId);
      projectFilter = ` AND t.project_id = $${params.length}`;
    }
    const result = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE q.verdict = 'pass')::int AS pass,
              COUNT(*) FILTER (WHERE q.verdict = 'fail')::int AS fail,
              COUNT(*) FILTER (WHERE q.verdict = 'partial')::int AS partial,
              COUNT(*) FILTER (WHERE q.verdict = 'error')::int AS error_count,
              COUNT(*) FILTER (WHERE q.status IN ('queued', 'claimed'))::int AS pending
         FROM qa_verifications q
         JOIN tickets t ON t.id = q.ticket_id
        WHERE t.deleted_at IS NULL
          AND q.created_at >= $1${projectFilter}`,
      params
    ));
    if (!result) return null;
    const row = (result.rows && result.rows[0]) || {};
    return {
      total: finiteNumber(row.total, 0),
      pending: finiteNumber(row.pending, 0),
      verdicts: {
        pass: finiteNumber(row.pass, 0),
        fail: finiteNumber(row.fail, 0),
        partial: finiteNumber(row.partial, 0),
        error: finiteNumber(row.error_count, 0),
      },
    };
  }

  async queryTasks(projectId, sinceIso) {
    const params = [sinceIso];
    let projectFilter = '';
    if (projectId !== null) {
      params.push(projectId);
      projectFilter = ` AND t.project_id = $${params.length}`;
    }
    const result = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE wt.status = 'pending')::int AS pending,
              COUNT(*) FILTER (WHERE wt.status = 'ready')::int AS ready,
              COUNT(*) FILTER (WHERE wt.status = 'blocked')::int AS blocked,
              COUNT(*) FILTER (WHERE wt.status = 'claiming')::int AS claiming,
              COUNT(*) FILTER (WHERE wt.status = 'running')::int AS running,
              COUNT(*) FILTER (WHERE wt.status = 'awaiting_approval')::int AS awaiting_approval,
              COUNT(*) FILTER (WHERE wt.status = 'completed')::int AS completed,
              COUNT(*) FILTER (WHERE wt.status = 'failed')::int AS failed,
              COUNT(*) FILTER (WHERE wt.status = 'cancelled')::int AS cancelled,
              COUNT(*) FILTER (WHERE wt.status = 'dead_letter')::int AS dead_letter
         FROM work_tasks wt
         JOIN tickets t ON t.id = wt.ticket_id
        WHERE t.deleted_at IS NULL
          AND wt.created_at >= $1${projectFilter}`,
      params
    ));
    if (!result) return null;
    const row = (result.rows && result.rows[0]) || {};
    return {
      total: finiteNumber(row.total, 0),
      pending: finiteNumber(row.pending, 0),
      ready: finiteNumber(row.ready, 0),
      blocked: finiteNumber(row.blocked, 0),
      claiming: finiteNumber(row.claiming, 0),
      running: finiteNumber(row.running, 0),
      awaitingApproval: finiteNumber(row.awaiting_approval, 0),
      completed: finiteNumber(row.completed, 0),
      failed: finiteNumber(row.failed, 0),
      cancelled: finiteNumber(row.cancelled, 0),
      deadLetter: finiteNumber(row.dead_letter, 0),
    };
  }

  async queryHarness(projectId, sinceIso) {
    const params = [sinceIso];
    let projectFilter = '';
    if (projectId !== null) {
      params.push(projectId);
      projectFilter = ` AND COALESCE(r.project_id, t.project_id) = $${params.length}`;
    }
    const runs = await this.optional(() => this.db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE r.status = 'succeeded')::int AS succeeded,
              COUNT(*) FILTER (WHERE r.status IN ('failed', 'dead_letter'))::int AS failed,
              COUNT(*) FILTER (WHERE r.status = 'running')::int AS running,
              percentile_cont(0.5) WITHIN GROUP (
                ORDER BY EXTRACT(EPOCH FROM (r.finished_at - r.started_at))
              ) FILTER (WHERE r.finished_at IS NOT NULL) AS p50,
              percentile_cont(0.95) WITHIN GROUP (
                ORDER BY EXTRACT(EPOCH FROM (r.finished_at - r.started_at))
              ) FILTER (WHERE r.finished_at IS NOT NULL) AS p95
         FROM harness_runs r
         JOIN tickets t ON t.id = r.ticket_id
        WHERE t.deleted_at IS NULL
          AND r.started_at >= $1${projectFilter}`,
      params
    ));
    if (!runs) return null;
    const row = (runs.rows && runs.rows[0]) || {};
    const total = finiteNumber(row.total, 0);
    const running = finiteNumber(row.running, 0);
    const succeeded = finiteNumber(row.succeeded, 0);
    const terminal = total - running;
    const steps = await this.optional(() => this.db.query(
      `WITH ordered AS (
         SELECT c.step, c.created_at,
                COALESCE(
                  LAG(c.created_at) OVER (PARTITION BY c.run_id ORDER BY c.created_at, c.id),
                  r.started_at
                ) AS previous_at
           FROM harness_checkpoints c
           JOIN harness_runs r ON r.id = c.run_id
           JOIN tickets t ON t.id = r.ticket_id
          WHERE t.deleted_at IS NULL
            AND r.started_at >= $1${projectFilter}
            AND c.step IN ('cloned', 'prompting', 'verifying', 'done')
       )
       SELECT step,
              COUNT(*)::int AS samples,
              percentile_cont(0.5) WITHIN GROUP (
                ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (created_at - previous_at)))
              ) AS p50,
              percentile_cont(0.95) WITHIN GROUP (
                ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (created_at - previous_at)))
              ) AS p95
         FROM ordered
        GROUP BY step`,
      params
    ));
    const stepMap = {
      claim: null,
      clone: null,
      prompt: null,
      verify: null,
      publish: null,
    };
    if (steps) {
      const bucketByStep = {
        cloned: 'clone',
        prompting: 'prompt',
        verifying: 'verify',
        done: 'publish',
      };
      for (const stepRow of steps.rows || []) {
        const bucket = bucketByStep[stepRow.step];
        if (!bucket) continue;
        stepMap[bucket] = {
          samples: finiteNumber(stepRow.samples, 0),
          p50Seconds: stepRow.p50 == null ? null : Math.round(Number(stepRow.p50)),
          p95Seconds: stepRow.p95 == null ? null : Math.round(Number(stepRow.p95)),
        };
      }
    }
    return {
      runs: {
        total,
        succeeded,
        failed: finiteNumber(row.failed, 0),
        running,
        successRate: terminal > 0 ? roundNumber(succeeded / terminal) : null,
        durationSeconds: {
          p50: row.p50 == null ? null : Math.round(Number(row.p50)),
          p95: row.p95 == null ? null : Math.round(Number(row.p95)),
        },
      },
      stepDurationSeconds: stepMap,
    };
  }

  async queryReadiness(projectId, sinceIso) {
    const params = [sinceIso];
    let projectFilter = '';
    if (projectId !== null) {
      params.push(projectId);
      projectFilter = ` AND t.project_id = $${params.length}`;
    }
    const blocked = await this.optional(() => this.db.query(
      `SELECT COUNT(DISTINCT e.ticket_id)::int AS blocked,
              COUNT(*)::int AS events
         FROM ticket_readiness_events e
         JOIN tickets t ON t.id = e.ticket_id
        WHERE e.action = 'blocked'
          AND t.deleted_at IS NULL
          AND e.created_at >= $1${projectFilter}`,
      params
    ));
    if (!blocked) return null;
    const codes = await this.optional(() => this.db.query(
      `SELECT code, COUNT(*)::int AS count
         FROM ticket_readiness_events e
         JOIN tickets t ON t.id = e.ticket_id
         CROSS JOIN LATERAL jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(e.after_state -> 'issues') = 'array'
                THEN e.after_state -> 'issues'
                ELSE '[]'::jsonb END
         ) AS code
        WHERE e.action = 'blocked'
          AND t.deleted_at IS NULL
          AND e.created_at >= $1${projectFilter}
        GROUP BY code
        ORDER BY count DESC, code ASC
        LIMIT 5`,
      params
    ));
    const row = (blocked.rows && blocked.rows[0]) || {};
    return {
      blocked: finiteNumber(row.blocked, 0),
      events: finiteNumber(row.events, 0),
      topCodes: codes
        ? (codes.rows || []).map((codeRow) => ({
            code: safeCode(codeRow.code),
            count: finiteNumber(codeRow.count, 0),
          }))
        : null,
    };
  }

  async queryStorage() {
    try {
      const stats = this.statfs ? await this.statfs() : null;
      if (!stats) return null;
      const bsize = finiteNumber(stats.bsize ?? stats.frsize);
      const availableBlocks = finiteNumber(stats.bavail ?? stats.bfree);
      const freeInodes = finiteNumber(stats.ffree ?? stats.files);
      if (bsize === null || availableBlocks === null || freeInodes === null) return null;
      return {
        diskFreeBytes: Math.max(0, Math.round(availableBlocks * bsize)),
        inodesFree: Math.max(0, Math.round(freeInodes)),
      };
    } catch {
      return null;
    }
  }
}

module.exports = new FlowMetricsService();
module.exports.FlowMetricsService = FlowMetricsService;
module.exports.FlowMetricsHelpers = {
  deriveStage,
  deriveStageDetail,
  percentile,
  parseWindow,
  isUndefinedTable,
  WINDOWS,
  SUMMARY_STAGES,
  CANONICAL_STAGES,
};
