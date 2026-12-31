const crypto = require('crypto');
const { pool } = require('../db');
const WorkGraphService = require('./WorkGraphService');
const WorkConflictService = require('./WorkConflictService');
const {
  ValidationError,
  ConflictError,
  NotFoundError,
  ForbiddenError,
} = require('../errors/HttpError');

/**
 * fg-40 FR1/FR2/FR9: versioned work plan/task storage, role mapping, DAG
 * validation and human approval state. Orchestration is default-off.
 */

const TASK_ROLES = Object.freeze(['architect', 'builder', 'fixer', 'reviewer']);
const ROLE_MAP = Object.freeze({
  architect: 'planner',
  builder: 'worker',
  fixer: 'worker',
  reviewer: 'reviewer',
});
const RUNTIME_ROLES = Object.freeze(['planner', 'worker', 'reviewer', 'merger']);
const NON_TERMINAL_PLAN_STATUSES = Object.freeze([
  'pending_approval',
  'approved',
  'running',
  'integrating',
]);
const TERMINAL_PLAN_STATUSES = Object.freeze([
  'completed',
  'failed',
  'cancelled',
  'rejected',
]);
const PLAN_STATUSES = Object.freeze([
  ...NON_TERMINAL_PLAN_STATUSES,
  ...TERMINAL_PLAN_STATUSES,
]);
const MAX_PLAN_PAYLOAD_BYTES = 256 * 1024;
const MAX_TITLE = 240;
const MAX_DESCRIPTION = 4000;
const MAX_STRING = 500;
const MAX_KEY = /^[a-z][a-z0-9_-]{0,63}$/;

function boolEnv(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

function isEnabled(env = process.env) {
  return boolEnv(env.WORK_ORCHESTRATION_ENABLED);
}

function assertEnabled(env = process.env) {
  if (!isEnabled(env)) {
    const error = new ConflictError('Work orchestration is disabled (WORK_ORCHESTRATION_ENABLED=false)');
    error.code = 'WORK_ORCHESTRATION_DISABLED';
    throw error;
  }
}

function mapTaskRole(role) {
  const normalized = String(role || '').trim().toLowerCase();
  if (!TASK_ROLES.includes(normalized)) {
    throw new ValidationError(`task role must be one of: ${TASK_ROLES.join(', ')}`);
  }
  return ROLE_MAP[normalized];
}

function canonicalChecksum(value) {
  const canonical = (input) => {
    if (input === null || input === undefined) return 'null';
    if (typeof input !== 'object') return JSON.stringify(input);
    if (Array.isArray(input)) return `[${input.map(canonical).join(',')}]`;
    const keys = Object.keys(input).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(input[key])}`).join(',')}}`;
  };
  return crypto.createHash('sha256').update(canonical(value)).digest('hex');
}

function boundedString(value, field, max = MAX_STRING, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${field} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  const text = value.trim();
  if (required && !text) throw new ValidationError(`${field} is required`);
  if (text.length > max) throw new ValidationError(`${field} exceeds ${max} characters`);
  return text;
}

function normalizeBudget(raw, defaultRetries = 1) {
  if (raw === undefined || raw === null) {
    return { maxCostUsd: null, maxRetries: defaultRetries };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('task budget must be an object');
  }
  const budget = {};
  if (raw.maxCostUsd !== undefined && raw.maxCostUsd !== null) {
    const value = Number(raw.maxCostUsd);
    if (!Number.isFinite(value) || value < 0 || value > 10_000) {
      throw new ValidationError('budget.maxCostUsd must be between 0 and 10000');
    }
    budget.maxCostUsd = Math.round(value * 1e6) / 1e6;
  } else {
    budget.maxCostUsd = null;
  }
  const retries = raw.maxRetries === undefined || raw.maxRetries === null
    ? defaultRetries
    : Number(raw.maxRetries);
  if (!Number.isInteger(retries) || retries < 0 || retries > 10) {
    throw new ValidationError('budget.maxRetries must be an integer between 0 and 10');
  }
  budget.maxRetries = retries;
  if (raw.maxDurationSeconds !== undefined && raw.maxDurationSeconds !== null) {
    const seconds = Number(raw.maxDurationSeconds);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400) {
      throw new ValidationError('budget.maxDurationSeconds must be between 1 and 86400');
    }
    budget.maxDurationSeconds = seconds;
  }
  if (raw.maxTokens !== undefined && raw.maxTokens !== null) {
    const tokens = Number(raw.maxTokens);
    if (!Number.isInteger(tokens) || tokens < 1 || tokens > 10_000_000) {
      throw new ValidationError('budget.maxTokens must be between 1 and 10000000');
    }
    budget.maxTokens = tokens;
  }
  return budget;
}

function normalizeAcceptanceChecks(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ValidationError('acceptanceChecks must be an array');
  if (raw.length > 20) throw new ValidationError('acceptanceChecks exceeds 20 entries');
  return raw.map((item, index) => {
    const check = typeof item === 'string'
      ? { name: item.trim() }
      : item;
    if (!check || typeof check !== 'object' || Array.isArray(check)) {
      throw new ValidationError(`acceptanceChecks[${index}] must be a string or object`);
    }
    const name = boundedString(
      String(check.name ?? check.command ?? ''),
      `acceptanceChecks[${index}].name`,
      300,
      { required: true }
    );
    const out = { name };
    if (check.command != null) {
      out.command = boundedString(String(check.command), `acceptanceChecks[${index}].command`, 500, { required: true });
    }
    if (check.timeoutSeconds != null) {
      const timeout = Number(check.timeoutSeconds);
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600) {
        throw new ValidationError(`acceptanceChecks[${index}].timeoutSeconds must be 1..3600`);
      }
      out.timeoutSeconds = timeout;
    }
    return out;
  });
}

function normalizePlanInput(input = {}, { ticketId, version = 1 } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('plan payload must be an object');
  }
  const rawTasks = Array.isArray(input.tasks)
    ? input.tasks
    : (input.graph && Array.isArray(input.graph.tasks) ? input.graph.tasks : null);
  if (!rawTasks) throw new ValidationError('plan.tasks must be an array');
  if (rawTasks.length === 0) throw new ValidationError('work plan must contain at least one task');
  if (rawTasks.length > WorkGraphService.MAX_TASKS) {
    throw new ValidationError(`work plan exceeds ${WorkGraphService.MAX_TASKS} tasks`);
  }
  const baseBranch = boundedString(
    input.baseBranch ?? input.base_branch ?? null,
    'baseBranch',
    200
  );
  const baseShaInput = boundedString(input.baseSha ?? input.base_sha ?? null, 'baseSha', 80);
  if (baseShaInput && !/^[0-9a-f]{7,64}$/i.test(baseShaInput)) {
    throw new ValidationError('baseSha must be a git SHA');
  }
  const integrationBranch = boundedString(
    input.integrationBranch ?? input.integration_branch ?? null,
    'integrationBranch',
    240
  ) || (ticketId ? `vibecode/ticket-${ticketId}/integration` : null);

  const tasks = rawTasks.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ValidationError(`task ${index} must be an object`);
    }
    const taskKey = String(raw.taskKey ?? raw.key ?? raw.task_key ?? '').trim().toLowerCase();
    if (!MAX_KEY.test(taskKey)) {
      throw new ValidationError(
        `task ${index} key must match ${MAX_KEY}`
      );
    }
    const role = String(raw.role ?? '').trim().toLowerCase();
    const runtimeRole = mapTaskRole(role);
    const title = boundedString(String(raw.title ?? ''), `task ${taskKey} title`, MAX_TITLE, { required: true });
    const description = boundedString(
      raw.description === undefined || raw.description === null ? '' : String(raw.description),
      `task ${taskKey} description`,
      MAX_DESCRIPTION
    ) || '';
    const dependsOnRaw = raw.dependsOn ?? raw.depends_on ?? [];
    if (!Array.isArray(dependsOnRaw)) {
      throw new ValidationError(`task ${taskKey} dependsOn must be an array`);
    }
    const dependsOn = Array.from(new Set(dependsOnRaw.map((dep) => String(dep).trim().toLowerCase()))).sort();
    const writeScope = WorkConflictService.validateWriteScope(raw.writeScope ?? raw.write_scope ?? []);
    if (runtimeRole !== 'worker' && writeScope.length > 0) {
      throw new ValidationError(`task ${taskKey} is read-only and cannot declare a writeScope`);
    }
    if (runtimeRole === 'worker' && writeScope.length === 0) {
      throw new ValidationError(`task ${taskKey} worker requires a bounded writeScope`);
    }
    const taskBaseBranch = boundedString(
      raw.baseBranch ?? raw.base_branch ?? baseBranch,
      `task ${taskKey} baseBranch`,
      200
    );
    const taskBaseSha = boundedString(
      raw.baseSha ?? raw.base_sha ?? baseShaInput,
      `task ${taskKey} baseSha`,
      80
    );
    if (taskBaseSha && !/^[0-9a-f]{7,64}$/i.test(taskBaseSha)) {
      throw new ValidationError(`task ${taskKey} baseSha must be a git SHA`);
    }
    const priorityRaw = raw.priority === undefined || raw.priority === null ? 0 : Number(raw.priority);
    if (!Number.isInteger(priorityRaw) || priorityRaw < -100 || priorityRaw > 100) {
      throw new ValidationError(`task ${taskKey} priority must be an integer between -100 and 100`);
    }
    const positionRaw = raw.position === undefined || raw.position === null ? index : Number(raw.position);
    if (!Number.isInteger(positionRaw) || positionRaw < 0 || positionRaw > 10_000) {
      throw new ValidationError(`task ${taskKey} position is invalid`);
    }
    const budget = normalizeBudget(raw.budget, 1);
    const acceptanceChecks = normalizeAcceptanceChecks(raw.acceptanceChecks ?? raw.acceptance_checks);
    const branch = `vibecode/ticket-${ticketId}/${version}/${taskKey}`;
    return {
      taskKey,
      role,
      runtimeRole,
      title,
      description,
      dependsOn,
      writeScope,
      baseBranch: taskBaseBranch || null,
      baseSha: taskBaseSha || null,
      branch,
      acceptanceChecks,
      budget,
      maxRetries: budget.maxRetries,
      priority: priorityRaw,
      position: positionRaw,
      status: 'pending',
    };
  });

  WorkGraphService.validateGraph(tasks);
  const graph = { tasks };
  const payload = {
    ticketId: ticketId != null ? Number(ticketId) : null,
    version: Number(version),
    baseBranch: baseBranch || null,
    baseSha: baseShaInput || null,
    integrationBranch,
    graph,
  };
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PLAN_PAYLOAD_BYTES) {
    throw new ValidationError(`plan payload exceeds ${MAX_PLAN_PAYLOAD_BYTES} bytes`);
  }
  return {
    ...payload,
    checksum: canonicalChecksum(payload),
  };
}

async function emitAudit(type, { projectId = null, ticketId = null, payload = {} } = {}) {
  try {
    const HarnessEventService = require('./HarnessEventService');
    await HarnessEventService.emit({
      eventId: crypto.randomUUID(),
      traceId: crypto.randomUUID(),
      projectId,
      ticketId,
      type,
      payload,
    });
  } catch {
    // Audit emission is best effort for the orchestration service; DB state is
    // still durable and routes return only bounded error codes.
  }
}

async function withClient(db, fn) {
  if (db && typeof db.connect !== 'function') {
    return fn(db);
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function normalizePlanRow(row) {
  if (!row) return null;
  let graph = row.graph;
  if (typeof graph === 'string') {
    try { graph = JSON.parse(graph); } catch { graph = { tasks: [] }; }
  }
  return {
    ...row,
    id: row.id,
    project_id: row.project_id != null ? Number(row.project_id) : null,
    ticket_id: row.ticket_id != null ? Number(row.ticket_id) : null,
    version: Number(row.version),
    graph,
  };
}

function normalizeTaskRow(row) {
  if (!row) return null;
  const parseJson = (value, fallback) => {
    if (value == null) return fallback;
    if (typeof value === 'object') return value;
    try { return JSON.parse(value); } catch { return fallback; }
  };
  return {
    ...row,
    project_id: row.project_id != null ? Number(row.project_id) : null,
    ticket_id: row.ticket_id != null ? Number(row.ticket_id) : null,
    position: Number(row.position),
    priority: Number(row.priority || 0),
    attempts: Number(row.attempts || 0),
    max_retries: Number(row.max_retries || 0),
    depends_on: parseJson(row.depends_on, []),
    write_scope: parseJson(row.write_scope, []),
    acceptance_checks: parseJson(row.acceptance_checks, []),
    budget: parseJson(row.budget, {}),
  };
}

class WorkPlanService {
  isEnabled(env = process.env) { return isEnabled(env); }
  mapTaskRole(role) { return mapTaskRole(role); }

  async loadProjectDenyPaths(projectId, db = pool) {
    const result = await db.query(
      'SELECT additional_deny_paths FROM project_autonomy_policies WHERE project_id = $1 LIMIT 1',
      [Number(projectId)]
    );
    return result.rows?.[0]?.additional_deny_paths || [];
  }

  async createPlan({
    ticketId,
    projectId = null,
    actorId = null,
    actorType = 'human',
    plan = null,
    tasks = null,
    baseBranch = null,
    baseSha = null,
    integrationBranch = null,
    replaceExisting = false,
    version = null,
    db = pool,
    env = process.env,
  } = {}) {
    assertEnabled(env);
    const normalisedTicketId = Number(ticketId);
    if (!Number.isInteger(normalisedTicketId) || normalisedTicketId <= 0) {
      throw new ValidationError('ticketId must be a positive integer');
    }
    return withClient(db, async (client) => {
      const ticketResult = await client.query(
        `SELECT t.id, t.project_id, t.status
           FROM tickets t
          WHERE t.id = $1 AND t.deleted_at IS NULL
          FOR UPDATE`,
        [normalisedTicketId]
      );
      const ticket = ticketResult.rows?.[0];
      if (!ticket) throw new NotFoundError('Ticket not found');
      if (projectId != null && String(ticket.project_id) !== String(projectId)) {
        throw new ForbiddenError('Ticket does not belong to this project');
      }
      if (ticket.status === 'done') {
        throw new ConflictError('Cannot create a work plan for a done ticket');
      }
      const resolvedProjectId = Number(ticket.project_id);

      const active = await client.query(
        `SELECT id, status FROM work_plans
          WHERE ticket_id = $1
            AND status = ANY($2::text[])
          ORDER BY version DESC
          FOR UPDATE`,
        [normalisedTicketId, NON_TERMINAL_PLAN_STATUSES]
      );
      const activePlans = active.rows || [];
      if (activePlans.length > 0 && !replaceExisting) {
        throw new ConflictError('Ticket already has a non-terminal work plan; revise or cancel it first');
      }
      if (activePlans.some((row) => ['running', 'integrating'].includes(row.status))) {
        throw new ConflictError('Cannot revise a running or integrating work plan');
      }
      const versionResult = await client.query(
        `SELECT COALESCE(MAX(version), 0)::int AS max_version
           FROM work_plans WHERE ticket_id = $1`,
        [normalisedTicketId]
      );
      const nextVersion = version != null
        ? Number(version)
        : Number(versionResult.rows?.[0]?.max_version || 0) + 1;
      if (!Number.isInteger(nextVersion) || nextVersion <= 0) {
        throw new ValidationError('plan version must be positive');
      }

      const rawInput = plan || { tasks: tasks || [], baseBranch, baseSha, integrationBranch };
      const normalized = normalizePlanInput(rawInput, {
        ticketId: normalisedTicketId,
        version: nextVersion,
      });
      const graphPayload = {
        tasks: normalized.graph.tasks,
        baseBranch: normalized.baseBranch,
        baseSha: normalized.baseSha,
        integrationBranch: normalized.integrationBranch,
      };

      if (activePlans.length > 0 && replaceExisting) {
        await client.query(
          `UPDATE work_plans
              SET status = 'cancelled',
                  cancelled_by = COALESCE($3, cancelled_by),
                  cancelled_at = NOW(),
                  updated_at = NOW()
            WHERE ticket_id = $1
              AND status = ANY($2::text[])`,
          [normalisedTicketId, ['pending_approval', 'approved'], actorId]
        );
      }

      const inserted = await client.query(
        `INSERT INTO work_plans
           (project_id, ticket_id, version, status, graph, base_branch,
            integration_branch, checksum, created_by)
         VALUES ($1, $2, $3, 'pending_approval', $4::jsonb, $5, $6, $7, $8)
         RETURNING *`,
        [
          resolvedProjectId,
          normalisedTicketId,
          nextVersion,
          JSON.stringify(graphPayload),
          normalized.baseBranch,
          normalized.integrationBranch,
          normalized.checksum,
          actorId,
        ]
      );
      const planRow = inserted.rows?.[0];
      if (!planRow) throw new ConflictError('Work plan could not be created');
      const taskRows = [];
      for (const task of normalized.graph.tasks) {
        const taskResult = await client.query(
          `INSERT INTO work_tasks
             (plan_id, project_id, ticket_id, task_key, position, priority,
              role, runtime_role, title, description, depends_on, write_scope,
              base_branch, base_sha, branch, acceptance_checks, budget, status,
              max_retries)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb,
                   $12::jsonb, $13, $14, $15, $16::jsonb, $17::jsonb, 'pending', $18)
           RETURNING *`,
          [
            planRow.id,
            resolvedProjectId,
            normalisedTicketId,
            task.taskKey,
            task.position,
            task.priority,
            task.role,
            task.runtimeRole,
            task.title,
            task.description,
            JSON.stringify(task.dependsOn),
            JSON.stringify(task.writeScope),
            task.baseBranch,
            task.baseSha,
            task.branch,
            JSON.stringify(task.acceptanceChecks),
            JSON.stringify(task.budget),
            task.maxRetries,
          ]
        );
        if (taskResult.rows?.[0]) taskRows.push(normalizeTaskRow(taskResult.rows[0]));
      }
      await emitAudit('work.plan_created', {
        projectId: resolvedProjectId,
        ticketId: normalisedTicketId,
        payload: {
          planId: planRow.id,
          version: nextVersion,
          checksum: normalized.checksum,
          taskCount: normalized.graph.tasks.length,
          actorType,
        },
      });
      return {
        plan: normalizePlanRow(planRow),
        tasks: taskRows,
      };
    });
  }

  async revisePlan({
    planId,
    ticketId = null,
    projectId = null,
    actorId = null,
    actorType = 'human',
    plan = null,
    tasks = null,
    db = pool,
    env = process.env,
  } = {}) {
    assertEnabled(env);
    if (!planId) throw new ValidationError('planId is required');
    const existing = await this.getPlan(planId, { db });
    if (ticketId != null && String(existing.ticket_id) !== String(ticketId)) {
      throw new ForbiddenError('Plan does not belong to this ticket');
    }
    if (projectId != null && String(existing.project_id) !== String(projectId)) {
      throw new ForbiddenError('Plan does not belong to this project');
    }
    if (['running', 'integrating'].includes(existing.status)) {
      throw new ConflictError('Cannot revise a running or integrating work plan');
    }
    const created = await this.createPlan({
      ticketId: existing.ticket_id,
      projectId: existing.project_id,
      actorId,
      actorType,
      plan: plan || {
        tasks: tasks || existing.graph?.tasks || [],
        baseBranch: existing.graph?.baseBranch ?? existing.base_branch,
        baseSha: existing.graph?.baseSha ?? null,
        integrationBranch: existing.graph?.integrationBranch ?? existing.integration_branch,
      },
      replaceExisting: true,
      db,
      env,
    });
    return { ...created, previousPlanId: existing.id };
  }

  async getPlan(planId, { db = pool } = {}) {
    if (!planId) throw new ValidationError('planId is required');
    const result = await db.query('SELECT * FROM work_plans WHERE id = $1', [String(planId)]);
    if (!result.rows?.[0]) throw new NotFoundError('Work plan not found');
    return normalizePlanRow(result.rows[0]);
  }

  async listPlansForTicket(ticketId, { db = pool, limit = 20 } = {}) {
    const boundedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const result = await db.query(
      `SELECT * FROM work_plans
        WHERE ticket_id = $1
        ORDER BY version DESC
        LIMIT $2`,
      [Number(ticketId), boundedLimit]
    );
    return (result.rows || []).map(normalizePlanRow);
  }

  async listActivePlans({ db = pool, limit = 20 } = {}) {
    const boundedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const result = await db.query(
      `SELECT * FROM work_plans
        WHERE status IN ('approved', 'running')
        ORDER BY updated_at ASC, id ASC
        LIMIT $1`,
      [boundedLimit]
    );
    return (result.rows || []).map(normalizePlanRow);
  }

  async listPlansForProject(projectId, { db = pool, limit = 50, status = null } = {}) {
    const boundedLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const params = [Number(projectId)];
    let clause = '';
    if (status) {
      if (!PLAN_STATUSES.includes(status)) throw new ValidationError('invalid plan status');
      params.push(status);
      clause = `AND status = $${params.length}`;
    }
    params.push(boundedLimit);
    const result = await db.query(
      `SELECT * FROM work_plans
        WHERE project_id = $1 ${clause}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length}`,
      params
    );
    return (result.rows || []).map(normalizePlanRow);
  }

  async getActivePlanForTicket(ticketId, { db = pool } = {}) {
    const result = await db.query(
      `SELECT * FROM work_plans
        WHERE ticket_id = $1
          AND status = ANY($2::text[])
        ORDER BY version DESC
        LIMIT 1`,
      [Number(ticketId), NON_TERMINAL_PLAN_STATUSES]
    );
    return normalizePlanRow(result.rows?.[0] || null);
  }

  async listTasksForPlan(planId, { db = pool } = {}) {
    const result = await db.query(
      `SELECT * FROM work_tasks
        WHERE plan_id = $1
        ORDER BY priority ASC, position ASC, task_key ASC`,
      [String(planId)]
    );
    return (result.rows || []).map(normalizeTaskRow);
  }

  async listTasksForTicket(ticketId, { db = pool, planId = null } = {}) {
    const params = [Number(ticketId)];
    let clause = '';
    if (planId) {
      params.push(String(planId));
      clause = `AND plan_id = $${params.length}`;
    }
    const result = await db.query(
      `SELECT * FROM work_tasks
        WHERE ticket_id = $1 ${clause}
        ORDER BY priority ASC, position ASC, task_key ASC`,
      params
    );
    return (result.rows || []).map(normalizeTaskRow);
  }

  async getTask(taskId, { db = pool } = {}) {
    if (!taskId) throw new ValidationError('taskId is required');
    const result = await db.query('SELECT * FROM work_tasks WHERE id = $1', [String(taskId)]);
    if (!result.rows?.[0]) throw new NotFoundError('Work task not found');
    return normalizeTaskRow(result.rows[0]);
  }

  async listApprovalsForTicket(ticketId, { limit = 100, taskId = null, db = pool } = {}) {
    if (!ticketId) throw new ValidationError('ticketId is required');
    const boundedLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const params = [Number(ticketId)];
    let clause = '';
    if (taskId != null && taskId !== '') {
      const task = String(taskId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(task)) {
        throw new ValidationError('taskId must be a UUID');
      }
      params.push(task);
      clause = `AND task_id = $${params.length}`;
    }
    params.push(boundedLimit);
    const result = await db.query(
      `SELECT id, project_id, ticket_id, plan_id, task_id, plan_version,
              attempt, head_sha, scope_type, decision, actor_id, reason,
              checksum, created_at
         FROM work_task_approvals
        WHERE ticket_id = $1 ${clause}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length}`,
      params
    );
    return result.rows || [];
  }

  async getTaskByKey(planId, taskKey, { db = pool } = {}) {
    const result = await db.query(
      'SELECT * FROM work_tasks WHERE plan_id = $1 AND task_key = $2',
      [String(planId), String(taskKey)]
    );
    if (!result.rows?.[0]) throw new NotFoundError('Work task not found');
    return normalizeTaskRow(result.rows[0]);
  }

  async approvePlan({
    planId,
    actorId = null,
    actorType = 'human',
    ticketId = null,
    projectId = null,
    db = pool,
    env = process.env,
  } = {}) {
    assertEnabled(env);
    if (actorType !== 'human' || actorId == null) {
      throw new ForbiddenError('Only a human project member can approve a work plan');
    }
    if (!planId) throw new ValidationError('planId is required');
    return withClient(db, async (client) => {
      const result = await client.query(
        'SELECT * FROM work_plans WHERE id = $1 FOR UPDATE',
        [String(planId)]
      );
      const row = result.rows?.[0];
      if (!row) throw new NotFoundError('Work plan not found');
      if (ticketId != null && String(row.ticket_id) !== String(ticketId)) {
        throw new ForbiddenError('Plan does not belong to this ticket');
      }
      if (projectId != null && String(row.project_id) !== String(projectId)) {
        throw new ForbiddenError('Plan does not belong to this project');
      }
      if (row.status !== 'pending_approval') {
        throw new ConflictError(`Work plan is ${row.status} and cannot be approved`);
      }
      const plan = normalizePlanRow(row);
      const expected = canonicalChecksum({
        ticketId: Number(row.ticket_id),
        version: Number(row.version),
        baseBranch: plan.graph?.baseBranch ?? null,
        baseSha: plan.graph?.baseSha ?? null,
        integrationBranch: plan.graph?.integrationBranch ?? null,
        graph: { tasks: plan.graph?.tasks || [] },
      });
      if (expected !== row.checksum) {
        throw new ConflictError('Work plan checksum does not match its graph');
      }
      const updated = await client.query(
        `UPDATE work_plans
            SET status = 'approved',
                approved_by = $2,
                approved_at = NOW(),
                updated_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [String(planId), actorId]
      );
      const approval = await client.query(
        `INSERT INTO work_task_approvals
           (project_id, ticket_id, plan_id, plan_version, scope_type,
            decision, actor_id, checksum)
         VALUES ($1, $2, $3, $4, 'plan', 'approve', $5, $6)
         RETURNING *`,
        [row.project_id, row.ticket_id, row.id, row.version, actorId, row.checksum]
      );
      await emitAudit('work.plan_approved', {
        projectId: row.project_id,
        ticketId: row.ticket_id,
        payload: { planId: row.id, version: Number(row.version), checksum: row.checksum },
      });
      return {
        plan: normalizePlanRow(updated.rows?.[0] || row),
        approval: approval.rows?.[0] || null,
      };
    });
  }

  async rejectPlan({
    planId,
    actorId = null,
    actorType = 'human',
    reason = null,
    ticketId = null,
    projectId = null,
    db = pool,
    env = process.env,
  } = {}) {
    assertEnabled(env);
    if (actorType !== 'human' || actorId == null) {
      throw new ForbiddenError('Only a human project member can reject a work plan');
    }
    if (!planId) throw new ValidationError('planId is required');
    const boundedReason = reason == null ? null : boundedString(String(reason), 'reason', 500);
    return withClient(db, async (client) => {
      const result = await client.query(
        'SELECT * FROM work_plans WHERE id = $1 FOR UPDATE',
        [String(planId)]
      );
      const row = result.rows?.[0];
      if (!row) throw new NotFoundError('Work plan not found');
      if (ticketId != null && String(row.ticket_id) !== String(ticketId)) {
        throw new ForbiddenError('Plan does not belong to this ticket');
      }
      if (projectId != null && String(row.project_id) !== String(projectId)) {
        throw new ForbiddenError('Plan does not belong to this project');
      }
      if (!['pending_approval', 'approved'].includes(row.status)) {
        throw new ConflictError(`Work plan is ${row.status} and cannot be rejected`);
      }
      const updated = await client.query(
        `UPDATE work_plans
            SET status = 'rejected',
                rejected_by = $2,
                rejected_at = NOW(),
                rejection_reason = $3,
                updated_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [String(planId), actorId, boundedReason]
      );
      await client.query(
        `INSERT INTO work_task_approvals
           (project_id, ticket_id, plan_id, plan_version, scope_type,
            decision, actor_id, reason, checksum)
         VALUES ($1, $2, $3, $4, 'plan', 'reject', $5, $6, $7)
         RETURNING id`,
        [row.project_id, row.ticket_id, row.id, row.version, actorId, boundedReason, row.checksum]
      );
      await emitAudit('work.plan_rejected', {
        projectId: row.project_id,
        ticketId: row.ticket_id,
        payload: { planId: row.id, version: Number(row.version), reason: boundedReason },
      });
      return normalizePlanRow(updated.rows?.[0] || row);
    });
  }

  async cancelPlan({
    planId,
    actorId = null,
    actorType = 'human',
    ticketId = null,
    projectId = null,
    db = pool,
    env = process.env,
  } = {}) {
    assertEnabled(env);
    if (actorType !== 'human' || actorId == null) {
      throw new ForbiddenError('Only a human project member can cancel a work plan');
    }
    let cancelledTasks = 0;
    let cancelledLeases = 0;
    let failedRuns = 0;
    const plan = await withClient(db, async (client) => {
      const result = await client.query(
        `UPDATE work_plans
            SET status = 'cancelled',
                cancelled_by = $2,
                cancelled_at = NOW(),
                updated_at = NOW()
          WHERE id = $1
            AND ($3::bigint IS NULL OR ticket_id = $3)
            AND ($4::bigint IS NULL OR project_id = $4)
            AND status = ANY($5::text[])
          RETURNING *`,
        [String(planId), actorId, ticketId == null ? null : Number(ticketId),
          projectId == null ? null : Number(projectId), NON_TERMINAL_PLAN_STATUSES]
      );
      const row = result.rows?.[0];
      if (!row) {
        const existing = await client.query(
          'SELECT * FROM work_plans WHERE id = $1', [String(planId)]
        );
        const found = existing.rows?.[0];
        if (!found) throw new NotFoundError('Work plan not found');
        throw new ConflictError(`Work plan is ${found.status} and cannot be cancelled`);
      }

      // Cancel every non-terminal task and stop its active task run/lease so a
      // cancelled plan cannot leave a task running or let the ticket be picked
      // up taskless while task work is still active.
      const openTasks = await client.query(
        `SELECT id FROM work_tasks
          WHERE plan_id = $1
            AND status NOT IN ('completed', 'failed', 'cancelled', 'dead_letter')`,
        [row.id]
      );
      const taskIds = (openTasks.rows || []).map((task) => task.id);
      if (taskIds.length > 0) {
        const taskUpdate = await client.query(
          `UPDATE work_tasks
              SET status = 'cancelled',
                  error_code = 'PLAN_CANCELLED',
                  claim_lease_id = NULL,
                  claimed_runtime_id = NULL,
                  finished_at = COALESCE(finished_at, NOW()),
                  updated_at = NOW()
            WHERE plan_id = $1
              AND status NOT IN ('completed', 'failed', 'cancelled', 'dead_letter')`,
          [row.id]
        );
        cancelledTasks = (taskUpdate.rows || []).length || taskIds.length;

        const cancelled = await client.query(
          `UPDATE pool_leases
              SET state = 'cleanup',
                  token_hash = NULL,
                  token_expires_at = NULL,
                  error_code = COALESCE(error_code, 'PLAN_CANCELLED'),
                  metadata = COALESCE(metadata, '{}'::jsonb)
                    || jsonb_build_object('terminal_state', 'cancelled')
            WHERE work_task_id = ANY($1::uuid[])
              AND state IN ('queued', 'spawning', 'running')
            RETURNING id, project_id, ticket_id`,
          [taskIds]
        );
        cancelledLeases = (cancelled.rows || []).length;
        for (const lease of cancelled.rows || []) {
          await client.query(
            `INSERT INTO pool_lease_events
               (lease_id, project_id, ticket_id, event_type, metadata)
             VALUES ($1, $2, $3, 'lease.cancelled', $4::jsonb)`,
            [lease.id, lease.project_id, lease.ticket_id,
              JSON.stringify({ reason: 'plan_cancelled', planId: row.id })]
          );
        }

        const runs = await client.query(
          `UPDATE harness_runs
              SET status = 'failed',
                  error = 'work plan cancelled',
                  budget_reserved_usd = 0,
                  finished_at = COALESCE(finished_at, NOW()),
                  waiting_since = NULL
            WHERE work_task_id = ANY($1::uuid[])
              AND purpose = 'task'
              AND status = 'running'
            RETURNING id`,
          [taskIds]
        );
        failedRuns = (runs.rows || []).length;
        await client.query(
          'DELETE FROM harness_task_leases WHERE work_task_id = ANY($1::uuid[])',
          [taskIds]
        );
      }
      return normalizePlanRow(row);
    });
    await emitAudit('work.plan_cancelled', {
      projectId: plan.project_id,
      ticketId: plan.ticket_id,
      payload: {
        planId: plan.id,
        version: plan.version,
        cancelledTasks,
        cancelledLeases,
        failedRuns,
      },
    });
    return plan;
  }

  async approveTaskHead({
    ticketId,
    taskId = null,
    planId = null,
    scopeType = null,
    headSha = null,
    attempt = null,
    decision = 'approve',
    actorId = null,
    actorType = 'human',
    reason = null,
    projectId = null,
    db = pool,
    env = process.env,
  } = {}) {
    assertEnabled(env);
    if (actorType !== 'human' || actorId == null) {
      throw new ForbiddenError('Only a human project member can approve task or integration changes');
    }
    const resolvedScope = scopeType
      || (taskId ? 'task' : (headSha ? 'integration' : 'plan'));
    if (!['task', 'integration', 'plan'].includes(resolvedScope)) {
      throw new ValidationError('scopeType must be task, integration or plan');
    }
    if (!['approve', 'reject'].includes(decision)) {
      throw new ValidationError("decision must be 'approve' or 'reject'");
    }
    const normalisedHead = headSha == null || headSha === ''
      ? null
      : String(headSha).trim().toLowerCase();
    if (resolvedScope === 'integration' && !normalisedHead) {
      throw new ValidationError('headSha is required for integration approval');
    }
    if (normalisedHead && !/^[0-9a-f]{7,64}$/.test(normalisedHead)) {
      throw new ValidationError('headSha must be a git SHA');
    }
    const task = taskId ? await this.getTask(taskId, { db }) : null;
    if (task) {
      if (ticketId != null && String(task.ticket_id) !== String(ticketId)) {
        throw new ForbiddenError('Task does not belong to this ticket');
      }
      if (projectId != null && String(task.project_id) !== String(projectId)) {
        throw new ForbiddenError('Task does not belong to this project');
      }
    }
    const plan = planId
      ? await this.getPlan(planId, { db })
      : (task ? await this.getPlan(task.plan_id, { db }) : null);
    if (ticketId != null && String(task?.ticket_id ?? ticketId) !== String(ticketId)) {
      throw new ForbiddenError('Approval does not belong to this ticket');
    }
    const resolvedTicketId = Number(task?.ticket_id ?? ticketId ?? plan?.ticket_id ?? 0);
    const resolvedProjectId = Number(task?.project_id ?? projectId ?? plan?.project_id ?? 0);
    if (!resolvedTicketId || !resolvedProjectId) {
      throw new ValidationError('ticketId and project context are required');
    }
    const planVersion = plan ? Number(plan.version) : null;
    const resolvedAttempt = attempt == null ? null : Number(attempt);
    if (resolvedAttempt != null && (!Number.isInteger(resolvedAttempt) || resolvedAttempt <= 0)) {
      throw new ValidationError('attempt must be a positive integer');
    }
    const checksum = canonicalChecksum({
      taskId: task?.id ?? null,
      planId: plan?.id ?? null,
      planVersion,
      attempt: resolvedAttempt,
      headSha: normalisedHead,
      scopeType: resolvedScope,
      decision,
    });
    const result = await db.query(
      `INSERT INTO work_task_approvals
         (project_id, ticket_id, plan_id, task_id, plan_version, attempt,
          head_sha, scope_type, decision, actor_id, reason, checksum)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        resolvedProjectId,
        resolvedTicketId,
        plan?.id ?? null,
        task?.id ?? null,
        planVersion,
        resolvedAttempt,
        normalisedHead,
        resolvedScope,
        decision,
        actorId,
        reason == null ? null : boundedString(String(reason), 'reason', 500),
        checksum,
      ]
    );
    await emitAudit('work.approval_recorded', {
      projectId: resolvedProjectId,
      ticketId: resolvedTicketId,
      payload: {
        taskId: task?.id ?? null,
        planId: plan?.id ?? null,
        scopeType: resolvedScope,
        headSha: normalisedHead,
        decision,
      },
    });
    return result.rows?.[0] || {
      task_id: task?.id ?? null,
      plan_id: plan?.id ?? null,
      head_sha: normalisedHead,
      scope_type: resolvedScope,
      decision,
      checksum,
    };
  }

  async hasApproval({
    taskId = null,
    ticketId = null,
    headSha = null,
    attempt = null,
    planVersion = null,
    scopeType = 'task',
    db = pool,
  } = {}) {
    const params = [scopeType];
    const clauses = ['scope_type = $1'];
    if (taskId) {
      params.push(String(taskId));
      clauses.push(`task_id = $${params.length}`);
    }
    if (ticketId && scopeType === 'integration') {
      params.push(Number(ticketId));
      clauses.push(`ticket_id = $${params.length}`);
    }
    if (headSha) {
      params.push(String(headSha).toLowerCase());
      clauses.push(`head_sha = $${params.length}`);
    } else if (scopeType === 'task') {
      clauses.push('head_sha IS NULL');
    } else if (scopeType !== 'plan') {
      return false;
    }
    if (attempt != null) {
      params.push(Number(attempt));
      clauses.push(`attempt = $${params.length}`);
    }
    if (planVersion != null) {
      params.push(Number(planVersion));
      clauses.push(`plan_version = $${params.length}`);
    }
    const result = await db.query(
      `SELECT decision FROM work_task_approvals
        WHERE ${clauses.join(' AND ')}
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      params
    );
    return result.rows?.[0]?.decision === 'approve';
  }

  async requiresRiskyApproval({ projectId, paths = [], scopes = [], db = pool } = {}) {
    const denyPaths = await this.loadProjectDenyPaths(projectId, db);
    const pathHits = WorkConflictService.classifyPaths(paths, denyPaths);
    const scopeHits = WorkConflictService.classifyScopes(scopes, denyPaths);
    const hits = [...pathHits.hits, ...scopeHits.hits];
    const unique = new Map();
    for (const hit of hits) {
      unique.set(`${hit.path}:${hit.category}`, hit);
    }
    return {
      requiresApproval: unique.size > 0,
      hits: Array.from(unique.values()),
    };
  }

  async getPendingIntegrationApproval({ plan, db = pool } = {}) {
    if (!plan || plan.status !== 'integrating'
        || plan.error_code !== 'INTEGRATION_APPROVAL_REQUIRED') {
      return null;
    }
    try {
      const result = await db.query(
        `SELECT payload
           FROM harness_events
          WHERE ticket_id = $1
            AND type = 'work.approval_required'
            AND payload->>'scopeType' = 'integration'
            AND payload->>'planId' = $2
          ORDER BY created_at DESC, event_id DESC
          LIMIT 1`,
        [Number(plan.ticket_id), String(plan.id)]
      );
      let payload = result.rows?.[0]?.payload;
      if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch { payload = null; }
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
      const rawHead = typeof payload.headSha === 'string' ? payload.headSha.trim().toLowerCase() : '';
      const headSha = /^[0-9a-f]{7,64}$/.test(rawHead) ? rawHead : null;
      const hits = Array.isArray(payload.hits)
        ? payload.hits.slice(0, 50).map((hit) => ({
          path: hit?.path != null ? String(hit.path).slice(0, 512) : null,
          category: hit?.category != null ? String(hit.category).slice(0, 64) : null,
        }))
        : [];
      return { scopeType: 'integration', headSha, hits };
    } catch {
      return null;
    }
  }

  async getStatus({ ticketId = null, projectId = null, db = pool } = {}) {
    const plans = ticketId
      ? await this.listPlansForTicket(ticketId, { db, limit: 1 })
      : await this.listPlansForProject(projectId, { db, limit: 1 });
    const plan = plans[0] || null;
    if (!plan) {
      return {
        enabled: isEnabled(),
        plan: null,
        tasks: [],
        summary: { total: 0, completed: 0, failed: 0, running: 0, pending: 0 },
        pendingApproval: null,
      };
    }
    const tasks = await this.listTasksForPlan(plan.id, { db });
    const summary = {
      total: tasks.length,
      completed: tasks.filter((t) => t.status === 'completed').length,
      failed: tasks.filter((t) => ['failed', 'dead_letter'].includes(t.status)).length,
      running: tasks.filter((t) => ['claiming', 'running', 'awaiting_approval'].includes(t.status)).length,
      pending: tasks.filter((t) => ['pending', 'ready', 'blocked'].includes(t.status)).length,
      cancelled: tasks.filter((t) => t.status === 'cancelled').length,
    };
    const pendingApproval = await this.getPendingIntegrationApproval({ plan, db });
    return { enabled: isEnabled(), plan, tasks, summary, pendingApproval };
  }
}

module.exports = new WorkPlanService();
module.exports.WorkPlanService = WorkPlanService;
module.exports.TASK_ROLES = TASK_ROLES;
module.exports.ROLE_MAP = ROLE_MAP;
module.exports.RUNTIME_ROLES = RUNTIME_ROLES;
module.exports.NON_TERMINAL_PLAN_STATUSES = NON_TERMINAL_PLAN_STATUSES;
module.exports.TERMINAL_PLAN_STATUSES = TERMINAL_PLAN_STATUSES;
module.exports.PLAN_STATUSES = PLAN_STATUSES;
module.exports.isEnabled = isEnabled;
module.exports.assertEnabled = assertEnabled;
module.exports.mapTaskRole = mapTaskRole;
module.exports.normalizePlanInput = normalizePlanInput;
module.exports.canonicalChecksum = canonicalChecksum;
module.exports.emitAudit = emitAudit;
module.exports.normalizePlanRow = normalizePlanRow;
module.exports.normalizeTaskRow = normalizeTaskRow;
module.exports.withClient = withClient;
module.exports.NON_TERMINAL_PLAN_STATUSES_ARRAY = NON_TERMINAL_PLAN_STATUSES;
