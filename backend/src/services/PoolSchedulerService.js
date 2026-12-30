const crypto = require('crypto');
const { pool } = require('../db');
const TicketService = require('./TicketService');
const HarnessBudgetService = require('./HarnessBudgetService');
const HarnessPrivacyService = require('./HarnessPrivacyService');
const PoolLeaseService = require('./PoolLeaseService');
const PoolReaperService = require('./PoolReaperService');
const { DockerPoolDriver } = require('./DockerPoolDriver');
const { loadPoolConfig } = require('./PoolConfig');
const { ConflictError } = require('../errors/HttpError');
const logger = require('../utils/logger');

/**
 * fg-155: opt-in ephemeral multi-project worker pool scheduler.
 *
 * Each tick runs the bounded reaper, selects eligible backlog tickets across
 * projects with deficit/fair-share ordering, atomically claims work into
 * `pool_leases`, and spawns one fresh project-isolated container per lease.
 * Global and per-project caps, budget/kill-switch/privacy admission and
 * idempotent retry are enforced before any worker is created.
 */

const MODEL_RESOLUTION_SQL = `
  SELECT p.owner_id AS project_owner_id,
         pm.id AS model_id,
         pm.model,
         pc.provider_type,
         pc.base_url,
         pc.name AS credential_name
    FROM projects p
    JOIN provider_credentials pc
      ON pc.status = 'active'
     AND ((pc.project_id = p.id)
          OR (pc.project_id IS NULL AND pc.owner_id = p.owner_id))
    JOIN provider_models pm
      ON pm.credential_id = pc.id
     AND pm.status = 'verified'
     AND 'worker' = ANY(pm.roles)
   WHERE p.id = $1
   ORDER BY CASE WHEN pc.project_id = p.id THEN 0 ELSE 1 END, pm.id
   LIMIT 1`;

function parseMetadata(value) {
  if (!value) return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function ticketSortKey(ticket) {
  const stamp = ticket.createdAt || ticket.created_at || ticket.updatedAt || ticket.updated_at;
  const time = stamp ? new Date(stamp).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
}

const PRIORITY_RANK = Object.freeze({
  urgent: 0,
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
});

function compareTickets(a, b) {
  const priorityA = PRIORITY_RANK[String(a.priority || '').toLowerCase()] ?? 2;
  const priorityB = PRIORITY_RANK[String(b.priority || '').toLowerCase()] ?? 2;
  if (priorityA !== priorityB) return priorityA - priorityB;
  const diff = ticketSortKey(a) - ticketSortKey(b);
  if (diff !== 0) return diff;
  return Number(a.id) - Number(b.id);
}

function lastServedValue(lastServedAt, projectId) {
  if (!lastServedAt) return 0;
  if (lastServedAt instanceof Map) {
    return Number(lastServedAt.get(String(projectId)) || 0);
  }
  return Number(lastServedAt[String(projectId)] || 0);
}

/**
 * Fair-share selection across project buckets.
 *
 * Projects with fewer active leases are served first. Ties are broken by the
 * least-recently-served project so a continuously busy project cannot starve
 * others; within one tick the "active + taken" count alternates across
 * projects. Oldest-created ticket wins inside a project (id tie-break).
 */
function chooseFairCandidates(groups, {
  slots,
  lastServedAt = null,
} = {}) {
  const limit = Number(slots);
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const queues = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    if (!group || group.tickets == null) continue;
    const projectId = Number(group.projectId ?? group.project_id);
    if (!Number.isInteger(projectId) || projectId <= 0) continue;
    const active = Math.max(0, Number(group.active || 0));
    const cap = Number.isFinite(Number(group.cap)) ? Number(group.cap) : Number.POSITIVE_INFINITY;
    const tickets = Array.from(group.tickets)
      .filter((ticket) => ticket && ticket.id != null)
      .sort(compareTickets);
    if (tickets.length === 0 || active >= cap) continue;
    queues.push({
      ...group,
      projectId,
      active,
      cap,
      tickets,
      taken: 0,
    });
  }

  const selected = [];
  while (selected.length < limit) {
    const available = queues.filter((queue) => (
      queue.tickets.length > 0 && queue.active + queue.taken < queue.cap
    ));
    if (available.length === 0) break;
    available.sort((a, b) => {
      const loadDiff = (a.active + a.taken) - (b.active + b.taken);
      if (loadDiff !== 0) return loadDiff;
      const servedDiff = lastServedValue(lastServedAt, a.projectId)
        - lastServedValue(lastServedAt, b.projectId);
      if (servedDiff !== 0) return servedDiff;
      return a.projectId - b.projectId;
    });
    const queue = available[0];
    const ticket = queue.tickets.shift();
    queue.taken += 1;
    selected.push({
      ticket,
      projectId: queue.projectId,
      model: queue.model || null,
      policy: queue.policy || null,
      cap: queue.cap,
      active: queue.active + queue.taken,
    });
  }
  return selected;
}

function classifyAdmissionError(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '').toLowerCase();
  if (code === 'KILL_SWITCH' || message.includes('kill switch')) return 'KILL_SWITCH';
  if (code === 'PRIVACY_DENIED'
      || message.includes('privacy')
      || message.includes('local-only')
      || message.includes('local/self-hosted')
      || message.includes('residency')
      || message.includes('provider')) {
    return 'PRIVACY_DENIED';
  }
  return 'BUDGET_DENIED';
}

function publicLease(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    role: row.role,
    state: row.state,
    modelId: row.model_id != null ? Number(row.model_id) : null,
    provider: row.provider || null,
    model: row.model || null,
    runtimeId: row.runtime_id != null ? Number(row.runtime_id) : null,
    containerId: row.container_id || null,
    workspaceKey: row.workspace_key || null,
    createdAt: row.created_at || null,
    startedAt: row.started_at || null,
    heartbeatAt: row.heartbeat_at || null,
    leaseExpiresAt: row.lease_expires_at || null,
    finishedAt: row.finished_at || null,
    errorCode: row.error_code || null,
    cleanupAttempts: Number(row.cleanup_attempts || 0),
    metadata: PoolLeaseService.sanitizeMetadata(parseMetadata(row.metadata)),
  };
}

class PoolSchedulerService {
  constructor({
    configLoader = loadPoolConfig,
    leaseService = PoolLeaseService,
    reaper = PoolReaperService,
    budgetService = HarnessBudgetService,
    privacyService = HarnessPrivacyService,
    ticketService = TicketService,
  } = {}) {
    this.configLoader = configLoader;
    this.leaseService = leaseService;
    this.reaper = reaper;
    this.budgetService = budgetService;
    this.privacyService = privacyService;
    this.ticketService = ticketService;
    this.driver = null;
    this.lastServedAt = new Map();
    this.lastDeniedAt = new Map();
    this.interval = null;
    this.disabledCleanupTimer = null;
    this.stopped = false;
    this.runningTick = false;
    this.lastEventPurgeAt = 0;
  }

  getConfig() {
    return this.configLoader();
  }

  getDriver(driver = null) {
    if (driver) return driver;
    if (!this.driver) {
      this.driver = new DockerPoolDriver({ config: this.getConfig() });
    }
    return this.driver;
  }

  async resolveModel(projectId, client = pool) {
    const result = await client.query(MODEL_RESOLUTION_SQL, [projectId]);
    const row = result.rows?.[0];
    if (!row) return null;
    return {
      projectOwnerId: Number(row.project_owner_id),
      modelId: Number(row.model_id),
      model: row.model,
      providerType: row.provider_type,
      baseUrl: row.base_url || null,
      credentialName: row.credential_name || null,
      modelRef: row.credential_name
        ? `${row.credential_name}/${row.model}`
        : row.model,
    };
  }

  async recordDenied(projectId, reason, metadata = {}) {
    const key = `${projectId}:${reason}`;
    const now = Date.now();
    const previous = Number(this.lastDeniedAt.get(key) || 0);
    // Bound repeated admission-denial audit rows during sustained backpressure.
    if (now - previous < 5 * 60 * 1000) return;
    this.lastDeniedAt.set(key, now);
    await this.leaseService.recordEvent(pool, {
      leaseId: null,
      projectId,
      ticketId: null,
      eventType: 'lease.admission_denied',
      metadata: { reason, ...metadata },
    });
  }

  async activeLeaseRows(client = pool) {
    const result = await client.query(
      `SELECT id, project_id, ticket_id, state
         FROM pool_leases
        WHERE state IN ('queued', 'spawning', 'running')`
    );
    return result.rows || [];
  }

  async listBacklogProjects(limit, client = pool) {
    const result = await client.query(
      `SELECT DISTINCT t.project_id
         FROM tickets t
        WHERE t.deleted_at IS NULL
          AND t.status = 'backlog'
          AND t.assigned_runtime_id IS NULL
          AND (t.pr_url IS NULL OR BTRIM(t.pr_url) = '')
          AND NOT EXISTS (
            SELECT 1 FROM work_plans wp
             WHERE wp.ticket_id = t.id
               AND wp.status IN (
                 'pending_approval', 'approved', 'running', 'integrating'
               )
          )
        ORDER BY t.project_id
        LIMIT $1`,
      [limit]
    );
    return (result.rows || []).map((row) => Number(row.project_id));
  }

  async claimLease({ ticketId, projectId, model, metadata = {} }) {
    const db = await pool.connect();
    let committed = false;
    try {
      await db.query('BEGIN');
      const locked = await db.query(
        `SELECT id, project_id, status, assigned_runtime_id, pr_url
           FROM tickets
          WHERE id = $1 AND deleted_at IS NULL
          FOR UPDATE`,
        [ticketId]
      );
      const ticket = locked.rows?.[0];
      if (!ticket
          || String(ticket.project_id) !== String(projectId)
          || ticket.status !== 'backlog'
          || ticket.assigned_runtime_id != null
          || (ticket.pr_url && String(ticket.pr_url).trim() !== '')) {
        await db.query('ROLLBACK');
        return null;
      }
      const workPlan = await db.query(
        `SELECT 1 FROM work_plans
          WHERE ticket_id = $1
            AND status IN (
              'pending_approval', 'approved', 'running', 'integrating'
            )
          LIMIT 1`,
        [ticketId]
      );
      if (workPlan.rows?.length) {
        await db.query('ROLLBACK');
        return null;
      }
      const active = await db.query(
        `SELECT 1 FROM pool_leases
          WHERE ticket_id = $1
            AND work_task_id IS NULL
            AND state IN ('queued', 'spawning', 'running')
          LIMIT 1`,
        [ticketId]
      );
      if (active.rows?.length) {
        await db.query('ROLLBACK');
        return null;
      }
      const running = await db.query(
        `SELECT 1 FROM harness_runs
          WHERE ticket_id = $1
            AND status = 'running'
            AND purpose <> 'task'
          LIMIT 1`,
        [ticketId]
      );
      if (running.rows?.length) {
        await db.query('ROLLBACK');
        return null;
      }

      const leaseId = crypto.randomUUID();
      const leaseMetadata = {
        ...metadata,
        model_ref: model.modelRef,
        provider_base_url: model.baseUrl || null,
        project_owner_id: model.projectOwnerId,
        queued_at: new Date().toISOString(),
      };
      const inserted = await db.query(
        `INSERT INTO pool_leases
           (id, project_id, ticket_id, role, state, model_id, provider, model, metadata)
         VALUES ($1, $2, $3, 'worker', 'queued', $4, $5, $6, $7::jsonb)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [
          leaseId,
          projectId,
          ticketId,
          model.modelId,
          model.providerType,
          model.model,
          JSON.stringify(leaseMetadata),
        ]
      );
      const lease = inserted.rows?.[0];
      if (!lease) {
        await db.query('ROLLBACK');
        return null;
      }
      await db.query('COMMIT');
      committed = true;
      const normalized = PoolLeaseService.normalizeLease(lease);
      await this.leaseService.recordEvent(db, {
        leaseId: normalized.id,
        projectId: normalized.project_id,
        ticketId: normalized.ticket_id,
        eventType: 'lease.queued',
        metadata: { model_id: normalized.model_id, provider: normalized.provider },
      });
      return normalized;
    } catch (error) {
      if (!committed) await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  /**
   * fg-40: claim one approved work task through the same fg-155 admission
   * rules (pool flag, caps, kill switch, model resolution, privacy). Creates
   * one fresh queued lease bound to the task; provisioning/spawn reuse the
   * regular fg-155 path.
   */
  async claimTaskLease({
    taskId,
    planId = null,
    ticketId = null,
    projectId = null,
    runtimeRole = null,
    config = this.getConfig(),
    env = process.env,
    db = pool,
  } = {}) {
    if (!taskId) throw new ConflictError('taskId is required');
    const WorkPlanService = require('./WorkPlanService');
    if (!config.workOrchestrationEnabled || !WorkPlanService.isEnabled(env)) {
      const error = new ConflictError('Work orchestration is disabled');
      error.code = 'WORK_ORCHESTRATION_DISABLED';
      throw error;
    }
    if (!config.enabled) return null;
    const WorkConflictService = require('./WorkConflictService');
    const dbh = await db.connect();
    let committed = false;
    try {
      await dbh.query('BEGIN');
      const taskResult = await dbh.query(
        `SELECT t.*, p.status AS plan_status, p.version AS plan_version,
                p.checksum AS plan_checksum, p.project_id AS plan_project_id,
                p.ticket_id AS plan_ticket_id, p.integration_branch
           FROM work_tasks t
           JOIN work_plans p ON p.id = t.plan_id
          WHERE t.id = $1
          FOR UPDATE OF t, p`,
        [String(taskId)]
      );
      const rawTask = taskResult.rows?.[0];
      if (!rawTask) {
        await dbh.query('ROLLBACK');
        return null;
      }
      if (planId != null && String(rawTask.plan_id) !== String(planId)) {
        await dbh.query('ROLLBACK');
        return null;
      }
      if (ticketId != null && String(rawTask.ticket_id) !== String(ticketId)) {
        await dbh.query('ROLLBACK');
        return null;
      }
      if (projectId != null && String(rawTask.project_id) !== String(projectId)) {
        await dbh.query('ROLLBACK');
        return null;
      }
      if (!['approved', 'running'].includes(rawTask.plan_status)) {
        await dbh.query('ROLLBACK');
        return null;
      }
      if (!['pending', 'ready'].includes(rawTask.status)) {
        await dbh.query('ROLLBACK');
        return null;
      }
      if (Number(rawTask.attempts || 0) > Number(rawTask.max_retries || 0)) {
        await dbh.query(
          `UPDATE work_tasks
              SET status = 'dead_letter',
                  error_code = 'RETRY_LIMIT',
                  finished_at = COALESCE(finished_at, NOW()),
                  updated_at = NOW()
            WHERE id = $1`,
          [rawTask.id]
        );
        await dbh.query('COMMIT');
        committed = true;
        return null;
      }
      const parseJson = (value, fallback) => {
        if (value == null) return fallback;
        if (typeof value === 'object') return value;
        try { return JSON.parse(value); } catch { return fallback; }
      };
      const dependsOn = parseJson(rawTask.depends_on, []);
      const writeScope = parseJson(rawTask.write_scope, []);
      const allTasksResult = await dbh.query(
        `SELECT * FROM work_tasks WHERE plan_id = $1 FOR UPDATE`,
        [rawTask.plan_id]
      );
      const allTasks = allTasksResult.rows || [];
      const byKey = new Map(allTasks.map((row) => [row.task_key, row]));
      for (const dep of dependsOn) {
        if (byKey.get(dep)?.status !== 'completed') {
          await dbh.query('ROLLBACK');
          return null;
        }
      }
      const activeTasks = allTasks.filter((row) => (
        String(row.id) !== String(rawTask.id)
        && ['claiming', 'running', 'awaiting_approval'].includes(row.status)
      ));
      for (const activeTask of activeTasks) {
        const activeScope = parseJson(activeTask.write_scope, []);
        if (WorkConflictService.taskScopesOverlap(
          { write_scope: writeScope },
          { write_scope: activeScope }
        )) {
          await dbh.query('ROLLBACK');
          return null;
        }
      }
      const conflictingRun = await dbh.query(
        `SELECT 1 FROM harness_runs
          WHERE ticket_id = $1
            AND status = 'running'
            AND (work_task_id IS NULL OR work_task_id = $2)
          LIMIT 1`,
        [rawTask.ticket_id, rawTask.id]
      );
      if (conflictingRun.rows?.length) {
        await dbh.query('ROLLBACK');
        return null;
      }
      const conflictingLease = await dbh.query(
        `SELECT 1 FROM pool_leases
          WHERE ticket_id = $1
            AND state IN ('queued', 'spawning', 'running')
            AND (work_task_id IS NULL OR work_task_id = $2)
          LIMIT 1`,
        [rawTask.ticket_id, rawTask.id]
      );
      if (conflictingLease.rows?.length) {
        await dbh.query('ROLLBACK');
        return null;
      }

      // Declared baseline/risky scopes require a human task approval before
      // the task can be claimed.
      const denyResult = await dbh.query(
        'SELECT additional_deny_paths FROM project_autonomy_policies WHERE project_id = $1 LIMIT 1',
        [Number(rawTask.project_id)]
      );
      const denyPaths = denyResult.rows?.[0]?.additional_deny_paths || [];
      const risk = WorkConflictService.classifyScopes(writeScope, denyPaths);
      if (risk.requiresApproval) {
        const approval = await dbh.query(
          `SELECT decision FROM work_task_approvals
            WHERE task_id = $1
              AND scope_type = 'task'
              AND head_sha IS NULL
              AND plan_version = $2
            ORDER BY created_at DESC, id DESC
            LIMIT 1`,
          [rawTask.id, rawTask.plan_version != null ? Number(rawTask.plan_version) : null]
        );
        if (approval.rows?.[0]?.decision !== 'approve') {
          await dbh.query('ROLLBACK');
          return null;
        }
      }

      const policy = await this.budgetService.getPolicy(
        Number(rawTask.project_id),
        { ticketId: Number(rawTask.ticket_id), client: dbh }
      ).catch(() => null);
      if (!policy || policy.killSwitch) {
        await dbh.query('ROLLBACK');
        return null;
      }
      const projectCapPolicy = Number(policy?.quotas?.projectMaxConcurrentRuns);
      const baseProjectCap = config.projectMaxWorkers > 0
        ? Math.min(config.projectMaxWorkers, Number.isFinite(projectCapPolicy) ? projectCapPolicy : config.projectMaxWorkers)
        : (Number.isFinite(projectCapPolicy) ? projectCapPolicy : 1);
      if (baseProjectCap <= 0) {
        await dbh.query('ROLLBACK');
        return null;
      }
      const taskConcurrencyCap = Math.max(
        1,
        Number(config.taskMaxParallelPerProject || baseProjectCap)
      );
      const activeGlobal = await dbh.query(
        `SELECT COUNT(*)::int AS count FROM pool_leases
          WHERE state IN ('queued', 'spawning', 'running')`
      );
      if (Number(activeGlobal.rows?.[0]?.count || 0) >= Number(config.maxWorkers)) {
        await dbh.query('ROLLBACK');
        return null;
      }
      // The per-project pool cap covers every active lease (taskless and
      // task) in the project; the task concurrency cap is an additional limit
      // on active task leases only.
      const activeProject = await dbh.query(
        `SELECT COUNT(*)::int AS count FROM pool_leases
          WHERE project_id = $1
            AND state IN ('queued', 'spawning', 'running')`,
        [Number(rawTask.project_id)]
      );
      if (Number(activeProject.rows?.[0]?.count || 0) >= baseProjectCap) {
        await dbh.query('ROLLBACK');
        return null;
      }
      const activeProjectTasks = await dbh.query(
        `SELECT COUNT(*)::int AS count FROM pool_leases
          WHERE project_id = $1
            AND work_task_id IS NOT NULL
            AND state IN ('queued', 'spawning', 'running')`,
        [Number(rawTask.project_id)]
      );
      if (Number(activeProjectTasks.rows?.[0]?.count || 0) >= taskConcurrencyCap) {
        await dbh.query('ROLLBACK');
        return null;
      }
      if (Number(rawTask.attempts || 0) > Number(policy?.limits?.maxRetries ?? 2) + 1) {
        await dbh.query('ROLLBACK');
        return null;
      }

      let model;
      try {
        model = await this.resolveModel(Number(rawTask.project_id), dbh);
      } catch {
        model = null;
      }
      if (!model) {
        await dbh.query('ROLLBACK');
        return null;
      }
      try {
        await this.privacyService.assertProviderAllowed({
          projectId: Number(rawTask.project_id),
          provider: model.providerType,
          providerBaseUrl: model.baseUrl,
          providerRegion: env.AI_REGION || process.env.AI_REGION || null,
          client: dbh,
        });
      } catch {
        await dbh.query('ROLLBACK');
        return null;
      }

      const resolvedRuntimeRole = runtimeRole || rawTask.runtime_role || 'worker';
      if (!['planner', 'worker', 'reviewer'].includes(resolvedRuntimeRole)
          || String(resolvedRuntimeRole) !== String(rawTask.runtime_role)) {
        await dbh.query('ROLLBACK');
        return null;
      }
      const leaseId = crypto.randomUUID();
      const attempt = Number(rawTask.attempts || 0) + 1;
      const leaseMetadata = {
        source: 'work-orchestrator',
        work_task_id: rawTask.id,
        plan_id: rawTask.plan_id,
        plan_version: rawTask.plan_version != null ? Number(rawTask.plan_version) : null,
        task_key: rawTask.task_key,
        task_role: rawTask.role,
        runtime_role: resolvedRuntimeRole,
        task_branch: rawTask.branch,
        base_branch: rawTask.base_branch || null,
        base_sha: rawTask.base_sha || null,
        write_scope: writeScope,
        acceptance_checks: parseJson(rawTask.acceptance_checks, []),
        handoff_path: `/work-handoffs/${rawTask.id}/${attempt}.json`,
        attempt,
        model_ref: model.modelRef,
        provider_base_url: model.baseUrl || null,
        project_owner_id: model.projectOwnerId,
        queued_at: new Date().toISOString(),
      };
      const inserted = await dbh.query(
        `INSERT INTO pool_leases
           (id, project_id, ticket_id, work_task_id, role, state,
            model_id, provider, model, metadata)
         VALUES ($1, $2, $3, $4, $5, 'queued', $6, $7, $8, $9::jsonb)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [
          leaseId,
          Number(rawTask.project_id),
          Number(rawTask.ticket_id),
          rawTask.id,
          resolvedRuntimeRole,
          model.modelId,
          model.providerType,
          model.model,
          JSON.stringify(leaseMetadata),
        ]
      );
      const lease = inserted.rows?.[0];
      if (!lease) {
        await dbh.query('ROLLBACK');
        return null;
      }
      const updatedTask = await dbh.query(
        `UPDATE work_tasks
            SET status = 'claiming',
                attempts = attempts + 1,
                claim_lease_id = $2,
                claimed_runtime_id = NULL,
                error_code = NULL,
                updated_at = NOW()
          WHERE id = $1
            AND status IN ('pending', 'ready')
          RETURNING id`,
        [rawTask.id, leaseId]
      );
      if (!updatedTask.rows?.length) {
        await dbh.query('ROLLBACK');
        return null;
      }
      await dbh.query(
        `UPDATE work_plans
            SET status = 'running', updated_at = NOW()
          WHERE id = $1 AND status = 'approved'`,
        [rawTask.plan_id]
      );
      await dbh.query('COMMIT');
      committed = true;
      const normalized = PoolLeaseService.normalizeLease(lease);
      await this.leaseService.recordEvent(dbh, {
        leaseId: normalized.id,
        projectId: normalized.project_id,
        ticketId: normalized.ticket_id,
        eventType: 'lease.queued',
        metadata: {
          model_id: normalized.model_id,
          provider: normalized.provider,
          work_task_id: rawTask.id,
          task_key: rawTask.task_key,
        },
      });
      return normalized;
    } catch (error) {
      if (!committed) await dbh.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      dbh.release();
    }
  }

  async claimEligibleLeases({ config = this.getConfig(), limit = null } = {}) {
    const active = await this.activeLeaseRows();
    const activeByProject = new Map();
    const activeTicketIds = new Set();
    for (const row of active) {
      const projectId = Number(row.project_id);
      activeByProject.set(projectId, (activeByProject.get(projectId) || 0) + 1);
      activeTicketIds.add(String(row.ticket_id));
    }
    const activeCount = active.length;
    const remainingSlots = Math.min(
      config.maxWorkers - activeCount,
      config.maxQueued - activeCount,
      limit == null ? config.maxWorkers : Number(limit)
    );
    if (remainingSlots <= 0) return [];

    const projectIds = await this.listBacklogProjects(
      config.maxProjectsPerTick || 100
    );
    const groups = [];
    for (const projectId of projectIds) {
      let policy;
      try {
        policy = await this.budgetService.getPolicy(projectId);
      } catch (error) {
        logger.warn(`Pool admission could not load policy for project ${projectId}: ${error.message}`);
        await this.recordDenied(projectId, 'policy_unavailable');
        continue;
      }
      if (policy && policy.killSwitch) {
        await this.recordDenied(projectId, 'kill_switch');
        continue;
      }
      const policyCap = Number(policy?.quotas?.projectMaxConcurrentRuns);
      const cap = config.projectMaxWorkers > 0
        ? Math.min(config.projectMaxWorkers, Number.isFinite(policyCap) ? policyCap : config.projectMaxWorkers)
        : (Number.isFinite(policyCap) ? policyCap : 1);
      if (cap <= 0) {
        await this.recordDenied(projectId, 'project_cap');
        continue;
      }
      const activeInProject = activeByProject.get(projectId) || 0;
      if (activeInProject >= cap) continue;

      let model;
      try {
        model = await this.resolveModel(projectId);
      } catch (error) {
        logger.warn(`Pool admission could not resolve model for project ${projectId}: ${error.message}`);
        model = null;
      }
      if (!model) {
        await this.recordDenied(projectId, 'model_unavailable');
        continue;
      }
      try {
        await this.privacyService.assertProviderAllowed({
          projectId,
          provider: model.providerType,
          providerBaseUrl: model.baseUrl,
          providerRegion: process.env.AI_REGION || null,
        });
      } catch (error) {
        await this.recordDenied(projectId, 'privacy_denied', {
          error_code: error.code || null,
        });
        continue;
      }

      let tickets = [];
      try {
        tickets = await this.ticketService.findBacklog(projectId);
      } catch (error) {
        logger.warn(`Pool admission could not list backlog for project ${projectId}: ${error.message}`);
        tickets = [];
      }
      const eligible = (Array.isArray(tickets) ? tickets : []).filter((ticket) => {
        if (!ticket || ticket.id == null) return false;
        if (ticket.projectId != null && String(ticket.projectId) !== String(projectId)) return false;
        if (ticket.status && ticket.status !== 'backlog') return false;
        if (ticket.prUrl && String(ticket.prUrl).trim() !== '') return false;
        if (ticket.ready === false) return false;
        return !activeTicketIds.has(String(ticket.id));
      });
      if (eligible.length === 0) continue;
      groups.push({
        projectId,
        tickets: eligible,
        active: activeInProject,
        cap,
        model,
        policy,
      });
    }

    const selected = chooseFairCandidates(groups, {
      slots: remainingSlots,
      lastServedAt: this.lastServedAt,
    });
    const now = Date.now();
    const claimed = [];
    for (const item of selected) {
      if (this.stopped) break;
      try {
        const lease = await this.claimLease({
          ticketId: item.ticket.id,
          projectId: item.projectId,
          model: item.model,
          metadata: { source: 'pool-scheduler' },
        });
        if (lease) {
          claimed.push(lease);
          this.lastServedAt.set(String(item.projectId), now);
        }
      } catch (error) {
        if (error instanceof ConflictError) continue;
        logger.warn(`Pool claim failed for ticket ${item.ticket.id}: ${error.message}`);
      }
    }
    return claimed;
  }

  async provisionLeaseRuntime(rawLease, config) {
    const metadata = parseMetadata(rawLease.metadata);
    const db = await pool.connect();
    let committed = false;
    try {
      await db.query('BEGIN');
      let ownerId = metadata.project_owner_id != null
        ? Number(metadata.project_owner_id)
        : null;
      if (!ownerId) {
        const owner = await db.query(
          'SELECT owner_id FROM projects WHERE id = $1',
          [rawLease.project_id]
        );
        ownerId = Number(owner.rows?.[0]?.owner_id);
        if (!Number.isInteger(ownerId) || ownerId <= 0) {
          throw new Error('Project owner unavailable for pool lease');
        }
      }
      const leaseShort = String(rawLease.id).slice(0, 12);
      const nodeResult = await db.query(
        `INSERT INTO agent_nodes (owner_id, name, hostname, status)
         VALUES ($1, $2, 'pool-lease', 'active')
         RETURNING *`,
        [ownerId, `pool-lease-${leaseShort}`.slice(0, 100)]
      );
      const node = nodeResult.rows?.[0];
      if (!node) throw new Error('Ephemeral node creation failed');
      await db.query(
        `INSERT INTO agent_node_grants (node_id, project_id, role)
         VALUES ($1, $2, $3)`,
        [node.id, rawLease.project_id, rawLease.role || 'worker']
      );
      const runtimeResult = await db.query(
        `INSERT INTO agent_runtimes
           (node_id, name, role, model_id, concurrency, status, current_project_id)
         VALUES ($1, $2, $3, $4, 1, 'running', $5)
         RETURNING *`,
        [
          node.id,
          `pool-lease-${rawLease.id}`.slice(0, 120),
          rawLease.role || 'worker',
          rawLease.model_id,
          rawLease.project_id,
        ]
      );
      const runtime = runtimeResult.rows?.[0];
      if (!runtime) throw new Error('Ephemeral runtime creation failed');
      const workspaceKey = `lease-${rawLease.id}`;
      const updatedResult = await db.query(
        `UPDATE pool_leases
            SET state = 'spawning',
                runtime_id = $2,
                workspace_key = $3,
                lease_expires_at = NOW() + ($4::int * INTERVAL '1 second'),
                metadata = metadata || jsonb_build_object('node_id', $5::bigint)
          WHERE id = $1
            AND state = 'queued'
        RETURNING *`,
        [
          rawLease.id,
          runtime.id,
          workspaceKey,
          config.leaseTtlSeconds,
          node.id,
        ]
      );
      const updated = updatedResult.rows?.[0];
      if (!updated) throw new ConflictError('Pool lease is no longer queued');
      const minted = await this.leaseService.mintToken({
        leaseId: rawLease.id,
        ttlSeconds: config.tokenTtlSeconds,
        client: db,
      });
      await db.query('COMMIT');
      committed = true;
      return {
        lease: PoolLeaseService.normalizeLease(minted.lease || updated),
        runtime,
        node,
        token: minted.token,
        tokenExpiresAt: minted.expiresAt,
      };
    } catch (error) {
      if (!committed) await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  async markLeaseRunning(lease, spawnResult, config) {
    const result = await pool.query(
      `UPDATE pool_leases
          SET state = 'running',
              container_id = $2,
              started_at = COALESCE(started_at, NOW()),
              heartbeat_at = NOW(),
              lease_expires_at = NOW() + ($3::int * INTERVAL '1 second'),
              metadata = metadata || jsonb_build_object(
                'container_name', $4::text,
                'workspace_volume', $5::text
              )
        WHERE id = $1 AND state = 'spawning'
      RETURNING *`,
      [
        lease.id,
        spawnResult.containerId || null,
        config.leaseTtlSeconds,
        spawnResult.containerName || null,
        spawnResult.volumeName || null,
      ]
    );
    if (!result.rows?.[0]) {
      throw new Error('Pool lease state changed before spawn completion');
    }
    return PoolLeaseService.normalizeLease(result.rows[0]);
  }

  async transitionToCleanup(rawLease, terminalState, errorCode, drive, config, {
    eventType = 'lease.cancelled',
    metadata = {},
  } = {}) {
    const result = await pool.query(
      `UPDATE pool_leases
          SET state = 'cleanup',
              token_hash = NULL,
              token_expires_at = NULL,
              error_code = COALESCE($2, error_code),
              cleanup_attempts = cleanup_attempts + 1,
              metadata = metadata || jsonb_build_object('terminal_state', $3::text)
        WHERE id = $1
          AND state IN ('queued', 'spawning', 'running')
      RETURNING *`,
      [rawLease.id, errorCode || null, terminalState]
    );
    if (!result.rows?.[0]) {
      // Another scheduler instance already moved/cancelled this lease; never
      // overwrite its state or clean resources it owns.
      logger.warn(`Pool lease ${rawLease.id} changed state before ${eventType}`);
      return null;
    }
    const lease = PoolLeaseService.normalizeLease(result.rows[0]);
    await this.leaseService.releaseRuntimeResources(
      pool,
      lease,
      `pool lease ${terminalState}`
    ).catch((error) => {
      logger.warn(`Pool lease runtime release failed: ${error.message}`);
    });
    await this.leaseService.recordEvent(pool, {
      leaseId: lease.id,
      projectId: lease.project_id,
      ticketId: lease.ticket_id,
      eventType,
      metadata: { error_code: errorCode || null, ...metadata },
    });
    if (drive) {
      await this.reaper.cleanupLease({
        client: pool,
        drive,
        lease,
        maxAttempts: config.maxCleanupAttempts,
      });
    }
    return lease;
  }

  async spawnLease(rawLease, drive, config) {
    let provisioned;
    try {
      provisioned = await this.provisionLeaseRuntime(rawLease, config);
    } catch (error) {
      if (error instanceof ConflictError) {
        logger.warn(`Pool lease ${rawLease.id} is no longer queued; skipping spawn`);
        return { spawned: false, reason: 'LEASE_STATE_CHANGED' };
      }
      logger.warn(`Pool lease provisioning failed for ${rawLease.id}: ${error.message}`);
      await this.transitionToCleanup(rawLease, 'failed', 'PROVISION_FAILED', null, config, {
        eventType: 'lease.spawn_failed',
      }).catch(() => {});
      return { spawned: false, reason: 'PROVISION_FAILED' };
    }
    const lease = provisioned.lease;
    const metadata = parseMetadata(lease.metadata);

    try {
      const taskId = lease.work_task_id || lease.workTaskId || null;
      await this.budgetService.assertCanStart({
        projectId: lease.project_id,
        ticketId: lease.ticket_id,
        runtimeId: provisioned.runtime.id,
        model: lease.model,
        ...(taskId ? { workTaskId: taskId } : {}),
      });
    } catch (error) {
      const code = classifyAdmissionError(error);
      await this.transitionToCleanup(lease, 'cancelled', code, drive, config, {
        eventType: 'lease.cancelled',
        metadata: { reason: code.toLowerCase() },
      });
      return { spawned: false, reason: code };
    }

    if (this.stopped) {
      await this.transitionToCleanup(lease, 'cancelled', 'SCHEDULER_SHUTDOWN', drive, config, {
        eventType: 'lease.cancelled',
        metadata: { reason: 'scheduler_shutdown' },
      });
      return { spawned: false, reason: 'SCHEDULER_SHUTDOWN' };
    }

    try {
      if (!drive) throw new Error('Pool driver is not configured');
      const startedAt = Date.now();
      const spawnResult = await drive.spawn(lease, {
        token: provisioned.token,
        runtimeId: provisioned.runtime.id,
        nodeId: provisioned.node?.id ?? provisioned.runtime.node_id,
        modelRef: metadata.model_ref || lease.model,
        image: config.containerImage,
        network: config.containerNetwork,
      });
      const updated = await this.markLeaseRunning(lease, spawnResult, config);
      await this.leaseService.recordEvent(pool, {
        leaseId: lease.id,
        projectId: lease.project_id,
        ticketId: lease.ticket_id,
        eventType: 'lease.spawned',
        metadata: {
          runtime_id: provisioned.runtime.id,
          container_id: spawnResult.containerId || null,
          model_id: lease.model_id,
          provider: lease.provider,
          spawn_ms: Math.max(0, Date.now() - startedAt),
        },
      });
      return { spawned: true, lease: updated };
    } catch (error) {
      const safeError = PoolLeaseService.sanitizeMetadata({ error: error.message }).error;
      logger.warn(`Pool spawn failed for lease ${lease.id}: ${safeError}`);
      await this.transitionToCleanup(lease, 'failed', 'SPAWN_FAILED', drive, config, {
        eventType: 'lease.spawn_failed',
        metadata: { error: safeError },
      });
      return { spawned: false, reason: 'SPAWN_FAILED' };
    }
  }

  async spawnQueuedLeases({ drive, config = this.getConfig() } = {}) {
    const queued = await pool.query(
      `SELECT * FROM pool_leases
        WHERE state = 'queued'
        ORDER BY created_at ASC
        LIMIT $1`,
      [config.maxWorkers]
    );
    const rows = queued.rows || [];
    const summary = { spawned: 0, failed: 0, leases: [] };
    for (const row of rows) {
      if (this.stopped) break;
      const lease = PoolLeaseService.normalizeLease(row);
      const outcome = await this.spawnLease(lease, drive, config);
      if (outcome.spawned) {
        summary.spawned += 1;
        summary.leases.push(outcome.lease);
      } else {
        summary.failed += 1;
      }
    }
    return summary;
  }

  async runTick({ driver = null, force = false } = {}) {
    const config = this.getConfig();
    if (!config.enabled && !force) {
      return {
        skipped: 'disabled',
        claimed: 0,
        spawned: 0,
        failed: 0,
        reaper: null,
      };
    }
    if (this.stopped) {
      return {
        skipped: 'stopped',
        claimed: 0,
        spawned: 0,
        failed: 0,
        reaper: null,
      };
    }
    const drive = driver || (config.enabled ? this.getDriver() : null);
    let reaperSummary = null;
    try {
      reaperSummary = await this.reaper.reapOnce({
        driver: drive,
        config,
        limit: config.maxReapPerTick,
      });
    } catch (error) {
      logger.error(`Pool reaper tick failed: ${error.message}`);
      reaperSummary = { error: true };
    }
    let tasksClaimed = 0;
    if (config.workOrchestrationEnabled) {
      try {
        const WorkOrchestratorService = require('./WorkOrchestratorService');
        const taskTick = await WorkOrchestratorService.tick({
          poolScheduler: this,
          config,
        });
        tasksClaimed = Number(taskTick?.claimed || 0);
      } catch (error) {
        logger.warn(`Work orchestrator tick failed: ${error.message}`);
      }
    }
    const claimed = await this.claimEligibleLeases({ config });
    const spawned = await this.spawnQueuedLeases({ drive, config });
    return {
      skipped: null,
      claimed: claimed.length,
      tasksClaimed,
      spawned: spawned.spawned,
      failed: spawned.failed,
      reaper: reaperSummary,
    };
  }

  async hasPendingPoolRows(client = pool, maxCleanupAttempts = 5) {
    const active = await client.query(
      `SELECT 1 FROM pool_leases
        WHERE state IN ('queued', 'spawning', 'running')
        LIMIT 1`
    );
    if (active.rows?.length) return true;
    const cleanup = await client.query(
      `SELECT 1 FROM pool_leases
        WHERE state = 'cleanup'
          AND cleanup_attempts < $1
          AND COALESCE((metadata->>'cleanup_alert')::boolean, FALSE) = FALSE
        LIMIT 1`,
      [maxCleanupAttempts]
    );
    return Boolean(cleanup.rows?.length);
  }

  /**
   * Cleanup-only path used when the scheduler is disabled on startup: no new
   * work is claimed, but any pre-existing active/cleanup leases (e.g. from a
   * crash or rollback with the flag turned off) are cancelled and destroyed.
   */
  async cleanupDisabledPool({ driver = null, config = this.getConfig() } = {}) {
    const pending = await this.hasPendingPoolRows(pool, config.maxCleanupAttempts);
    if (!pending) {
      if (this.disabledCleanupTimer) {
        clearInterval(this.disabledCleanupTimer);
        this.disabledCleanupTimer = null;
      }
      return { cancelled: 0, cleaned: 0, cleanupFailed: 0, done: true };
    }
    const drive = driver || this.getDriver();
    const result = await this.reaper.shutdownActive({
      driver: drive,
      config,
      limit: 1000,
    });
    if (!this.stopped) {
      const remaining = await this.hasPendingPoolRows(pool, config.maxCleanupAttempts);
      if (remaining && !this.disabledCleanupTimer) {
        this.disabledCleanupTimer = setInterval(() => {
          this.cleanupDisabledPool({ driver: drive, config }).catch((error) => {
            logger.error(`Pool disabled cleanup sweep failed: ${error.message}`);
          });
        }, config.tickIntervalMs);
        if (typeof this.disabledCleanupTimer.unref === 'function') {
          this.disabledCleanupTimer.unref();
        }
      } else if (!remaining && this.disabledCleanupTimer) {
        clearInterval(this.disabledCleanupTimer);
        this.disabledCleanupTimer = null;
      }
    }
    return { ...result, done: !pending };
  }

  async purgeExpiredEventsIfDue({ config = this.getConfig() } = {}) {
    const now = Date.now();
    if (now - this.lastEventPurgeAt < 6 * 60 * 60 * 1000) return null;
    this.lastEventPurgeAt = now;
    try {
      return await this.leaseService.purgeExpiredEvents({
        retentionDays: config.eventRetentionDays,
      });
    } catch (error) {
      logger.warn(`Pool lease event retention failed: ${error.message}`);
      return null;
    }
  }

  start({ driver = null } = {}) {
    const config = this.getConfig();
    if (!config.enabled) {
      logger.info('Pool scheduler disabled (POOL_SCHEDULER_ENABLED=false)');
      this.stopped = false;
      setImmediate(() => {
        if (this.stopped) return;
        this.cleanupDisabledPool({ driver }).catch((error) => {
          logger.error(`Pool disabled cleanup startup failed: ${error.message}`);
        });
      });
      return null;
    }
    if (this.interval) return this.interval;
    this.stopped = false;
    const drive = driver || this.getDriver();
    const tick = () => {
      if (this.stopped || this.runningTick) return;
      this.runningTick = true;
      this.purgeExpiredEventsIfDue({ config });
      this.runTick({ driver: drive })
        .catch((error) => {
          logger.error(`Pool scheduler tick failed: ${error.message}`);
        })
        .finally(() => {
          this.runningTick = false;
        });
    };
    // The first tick runs the startup reaper before claiming new work.
    this.interval = setInterval(tick, config.tickIntervalMs);
    if (typeof this.interval.unref === 'function') this.interval.unref();
    setImmediate(tick);
    return this.interval;
  }

  async stop({ driver = null, cleanup = true } = {}) {
    this.stopped = true;
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.disabledCleanupTimer) {
      clearInterval(this.disabledCleanupTimer);
      this.disabledCleanupTimer = null;
    }
    const config = this.getConfig();
    if (!cleanup) {
      return { cancelled: 0, cleaned: 0, cleanupFailed: 0 };
    }
    const drive = driver || this.getDriver();
    if (!drive) return { cancelled: 0, cleaned: 0, cleanupFailed: 0 };
    return this.reaper.shutdownActive({ driver: drive, config });
  }

  async getStatus({ projectId = null, limit = 100 } = {}) {
    const config = this.getConfig();
    const boundedLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const params = [];
    let projectFilter = '';
    if (projectId != null) {
      const id = Number(projectId);
      if (!Number.isInteger(id) || id <= 0) {
        throw new Error('projectId must be a positive integer');
      }
      params.push(id);
      projectFilter = `WHERE project_id = $1`;
    }
    const countsParams = [...params];
    const counts = await pool.query(
      `SELECT state, COUNT(*)::int AS count
         FROM pool_leases
         ${projectFilter}
        GROUP BY state`,
      countsParams
    );
    const stateCounts = {};
    for (const row of counts.rows || []) {
      stateCounts[row.state] = Number(row.count || 0);
    }
    const leaseParams = [...params];
    const leaseLimitPlaceholder = params.length === 0 ? '$1' : '$2';
    leaseParams.push(boundedLimit);
    const leases = await pool.query(
      `SELECT l.*, p.name AS project_name
         FROM pool_leases l
         JOIN projects p ON p.id = l.project_id
         ${projectId != null ? 'WHERE l.project_id = $1' : ''}
        ORDER BY l.created_at DESC
        LIMIT ${leaseLimitPlaceholder}`,
      leaseParams
    );
    const activeStates = ['queued', 'spawning', 'running'];
    const active = Object.entries(stateCounts)
      .filter(([state]) => activeStates.includes(state))
      .reduce((sum, [, count]) => sum + count, 0);
    return {
      enabled: config.enabled,
      maxWorkers: config.maxWorkers,
      projectMaxWorkers: config.projectMaxWorkers,
      active,
      counts: stateCounts,
      leases: (leases.rows || []).map((row) => ({
        ...publicLease(row),
        projectName: row.project_name || null,
      })),
    };
  }

  async listLeaseEvents(leaseId, { limit = 100 } = {}) {
    const boundedLimit = Math.min(500, Math.max(1, Number(limit) || 100));
    const result = await pool.query(
      `SELECT e.id, e.lease_id, e.project_id, e.ticket_id, e.event_type,
              e.metadata, e.created_at
         FROM pool_lease_events e
        WHERE e.lease_id = $1
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT $2`,
      [leaseId, boundedLimit]
    );
    return (result.rows || []).map((row) => ({
      id: row.id,
      leaseId: row.lease_id,
      projectId: row.project_id != null ? Number(row.project_id) : null,
      ticketId: row.ticket_id != null ? Number(row.ticket_id) : null,
      type: row.event_type,
      metadata: PoolLeaseService.sanitizeMetadata(parseMetadata(row.metadata)),
      createdAt: row.created_at || null,
    }));
  }
}

const instance = new PoolSchedulerService();
module.exports = instance;
module.exports.PoolSchedulerService = PoolSchedulerService;
module.exports.chooseFairCandidates = chooseFairCandidates;
module.exports.publicLease = publicLease;
module.exports.parseMetadata = parseMetadata;
module.exports.classifyAdmissionError = classifyAdmissionError;
