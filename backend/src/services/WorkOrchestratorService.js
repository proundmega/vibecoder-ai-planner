const crypto = require('crypto');
const { pool } = require('../db');
const WorkPlanService = require('./WorkPlanService');
const WorkGraphService = require('./WorkGraphService');
const WorkConflictService = require('./WorkConflictService');
const { ValidationError, ConflictError, ForbiddenError, NotFoundError } = require('../errors/HttpError');

/**
 * fg-40 FR5/FR6/FR8/FR10/NFR2: deterministic intra-ticket scheduler.
 *
 * Selects ready tasks of approved/running plans in (priority, position,
 * task_key) order, serializes overlapping write scopes and delegates every
 * claim to the fg-155 PoolSchedulerService admission/provisioning path.
 * Disabled by default; duplicate ticks are safe because the state transition
 * to claiming is atomic in the lease claim transaction.
 */

const NON_TERMINAL_PLAN_STATUSES = Object.freeze([
  'pending_approval',
  'approved',
  'running',
  'integrating',
]);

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
    // Best effort; the durable task/lease rows are authoritative.
  }
}

class WorkOrchestratorService {
  constructor({
    poolScheduler = null,
    planService = WorkPlanService,
    graph = WorkGraphService,
    conflict = WorkConflictService,
    db = pool,
  } = {}) {
    this.poolScheduler = poolScheduler;
    this.planService = planService;
    this.graph = graph;
    this.conflict = conflict;
    this.db = db;
  }

  getScheduler() {
    if (!this.poolScheduler) {
      this.poolScheduler = require('./PoolSchedulerService');
    }
    return this.poolScheduler;
  }

  async tick({
    db = this.db,
    env = process.env,
    config = null,
    maxPlans = 20,
    poolScheduler = null,
  } = {}) {
    if (!WorkPlanService.isEnabled(env)) {
      return { skipped: 'disabled', plans: 0, claimed: 0, tasks: [] };
    }
    const scheduler = poolScheduler || this.getScheduler();
    const resolvedConfig = config || (scheduler.getConfig ? scheduler.getConfig() : {});
    if (resolvedConfig && resolvedConfig.enabled === false) {
      return { skipped: 'pool_disabled', plans: 0, claimed: 0, tasks: [] };
    }
    if (resolvedConfig && resolvedConfig.workOrchestrationEnabled === false) {
      return { skipped: 'disabled', plans: 0, claimed: 0, tasks: [] };
    }
    let recovery = null;
    try {
      // Requeue/dead-letter tasks whose lease and run vanished (for example
      // after a crash or expired lease) before selecting new work.
      recovery = await this.recover({ db });
    } catch (error) {
      recovery = { error: true, message: String(error?.message || error).slice(0, 200) };
    }
    const plans = await this.planService.listActivePlans({ db, limit: maxPlans });
    const claimed = [];
    const skipped = [];
    for (const plan of plans) {
      if (plan.status !== 'approved' && plan.status !== 'running') continue;
      const tasks = await this.planService.listTasksForPlan(plan.id, { db });
      const ready = this.graph.readyTasks(tasks, { statusOf: (task) => task.status });
      const active = tasks.filter((task) => (
        ['claiming', 'running', 'awaiting_approval'].includes(task.status)
      ));
      for (const task of ready) {
        const overlapsActive = active.some((other) => (
          String(other.id) !== String(task.id)
          && this.conflict.taskScopesOverlap(task, other)
        ));
        if (overlapsActive) {
          skipped.push({ taskId: task.id, taskKey: task.task_key, reason: 'scope_conflict' });
          continue;
        }
        if (Number(task.attempts || 0) > Number(task.max_retries || 0)) {
          skipped.push({ taskId: task.id, taskKey: task.task_key, reason: 'retry_limit' });
          continue;
        }
        let urgentApproval = false;
        try {
          const risk = await this.planService.requiresRiskyApproval({
            projectId: plan.project_id,
            scopes: task.write_scope || [],
            db,
          });
          if (risk.requiresApproval) {
            const approved = await this.planService.hasApproval({
              taskId: task.id,
              planVersion: plan.version,
              scopeType: 'task',
              db,
            });
            if (!approved) urgentApproval = true;
          }
        } catch {
          urgentApproval = false;
        }
        if (urgentApproval) {
          skipped.push({
            taskId: task.id,
            taskKey: task.task_key,
            reason: 'baseline_approval_required',
          });
          continue;
        }
        let lease = null;
        try {
          lease = await scheduler.claimTaskLease({
            taskId: task.id,
            planId: plan.id,
            ticketId: plan.ticket_id,
            projectId: plan.project_id,
            runtimeRole: task.runtime_role,
            config: resolvedConfig,
            env,
            db,
          });
        } catch (error) {
          if (error && (error.code === 'WORK_ORCHESTRATION_DISABLED'
              || error.code === 'WORK_PLAN_INVALID')) {
            skipped.push({ taskId: task.id, reason: 'disabled' });
            continue;
          }
          skipped.push({ taskId: task.id, reason: 'claim_failed' });
          continue;
        }
        if (lease) {
          claimed.push({
            taskId: task.id,
            taskKey: task.task_key,
            leaseId: lease.id,
          });
          active.push({ ...task, status: 'claiming' });
          await emitAudit('work.task_claimed', {
            projectId: plan.project_id,
            ticketId: plan.ticket_id,
            payload: {
              planId: plan.id,
              taskId: task.id,
              taskKey: task.task_key,
              leaseId: lease.id,
              attempt: Number(task.attempts || 0) + 1,
            },
          });
        } else {
          skipped.push({ taskId: task.id, taskKey: task.task_key, reason: 'admission_denied' });
        }
      }
    }
    return {
      skipped: null,
      recovery,
      plans: plans.length,
      claimed: claimed.length,
      tasks: claimed,
      skippedTasks: skipped,
    };
  }

  /**
   * Crash/expiry recovery: requeue running/claiming tasks whose lease and run
   * have both gone terminal, or dead-letter them when attempts are exhausted;
   * then mark dependents of failed tasks blocked without touching siblings.
   */
  async recover({ db = this.db, maxPlans = 50 } = {}) {
    const stale = await db.query(
      `SELECT t.id, t.plan_id, t.project_id, t.ticket_id, t.attempts, t.max_retries
         FROM work_tasks t
        WHERE t.status IN ('claiming', 'running')
          AND NOT EXISTS (
            SELECT 1 FROM pool_leases l
             WHERE l.work_task_id = t.id
               AND l.state IN ('queued', 'spawning', 'running')
          )
          AND NOT EXISTS (
            SELECT 1 FROM harness_runs r
             WHERE r.work_task_id = t.id
               AND r.status = 'running'
          )
        ORDER BY t.updated_at ASC, t.id ASC
        LIMIT $1`,
      [Number(maxPlans) || 50]
    );
    let requeued = 0;
    let deadLettered = 0;
    for (const task of stale.rows || []) {
      const exhausted = Number(task.attempts || 0) > Number(task.max_retries || 0);
      const result = await db.query(
        `UPDATE work_tasks
            SET status = $2,
                error_code = CASE WHEN $2 = 'dead_letter' THEN 'RETRY_LIMIT'
                                  ELSE COALESCE(error_code, 'LEASE_RECOVERED') END,
                claim_lease_id = NULL,
                claimed_runtime_id = NULL,
                finished_at = CASE WHEN $2 = 'dead_letter' THEN COALESCE(finished_at, NOW()) ELSE finished_at END,
                updated_at = NOW()
          WHERE id = $1
            AND status IN ('claiming', 'running')
          RETURNING id`,
        [task.id, exhausted ? 'dead_letter' : 'pending']
      );
      if ((result.rows || []).length > 0) {
        if (exhausted) deadLettered += 1;
        else requeued += 1;
        await emitAudit(exhausted ? 'work.task_failed' : 'work.task_retried', {
          projectId: task.project_id,
          ticketId: task.ticket_id,
          payload: {
            taskId: task.id,
            planId: task.plan_id,
            outcome: exhausted ? 'dead_letter' : 'requeued',
          },
        });
      }
    }
    const blocked = await this.markBlockedDependents({ db, maxPlans });
    return { requeued, deadLettered, blocked: blocked.changed };
  }

  async markBlockedDependents({ db = this.db, maxPlans = 50 } = {}) {
    const plans = await db.query(
      `SELECT DISTINCT plan_id FROM work_tasks
        WHERE status IN ('failed', 'dead_letter', 'cancelled')
        LIMIT $1`,
      [Number(maxPlans) || 50]
    );
    let changed = 0;
    for (const row of plans.rows || []) {
      const tasksResult = await db.query(
        'SELECT * FROM work_tasks WHERE plan_id = $1 ORDER BY priority ASC, position ASC, task_key ASC',
        [row.plan_id]
      );
      const tasks = (tasksResult.rows || []).map((task) => ({
        ...task,
        taskKey: task.task_key,
        dependsOn: typeof task.depends_on === 'string'
          ? JSON.parse(task.depends_on)
          : (task.depends_on || []),
      }));
      const blocked = this.graph.blockedByFailure(tasks);
      for (const item of blocked) {
        const result = await db.query(
          `UPDATE work_tasks
              SET status = 'blocked',
                  error_code = 'DEPENDENCY_FAILED',
                  updated_at = NOW()
            WHERE plan_id = $1 AND task_key = $2
              AND status NOT IN ('completed', 'failed', 'cancelled', 'dead_letter', 'blocked')
            RETURNING id`,
          [row.plan_id, item.taskKey]
        );
        changed += (result.rows || []).length;
      }
    }
    return { changed };
  }

  /**
   * Human-only re-plan/retry of a failed/dead-letter/blocked task.
   */
  async retryTask({
    taskId,
    actorId = null,
    actorType = 'human',
    ticketId = null,
    projectId = null,
    db = this.db,
    env = process.env,
  } = {}) {
    WorkPlanService.assertEnabled(env);
    if (actorType !== 'human' || actorId == null) {
      throw new ForbiddenError('Only a human project member can retry a work task');
    }
    if (!taskId) throw new ValidationError('taskId is required');
    const taskResult = await db.query('SELECT * FROM work_tasks WHERE id = $1', [String(taskId)]);
    const task = taskResult.rows?.[0];
    if (!task) throw new NotFoundError('Work task not found');
    if (ticketId != null && String(task.ticket_id) !== String(ticketId)) {
      throw new ForbiddenError('Task does not belong to this ticket');
    }
    if (projectId != null && String(task.project_id) !== String(projectId)) {
      throw new ForbiddenError('Task does not belong to this project');
    }
    if (!['failed', 'dead_letter', 'blocked', 'awaiting_approval'].includes(task.status)) {
      throw new ConflictError(`Only failed/blocked/awaiting tasks can be retried (task is ${task.status})`);
    }
    const updated = await db.query(
      `UPDATE work_tasks
          SET status = 'pending',
              attempts = 0,
              error_code = NULL,
              claim_lease_id = NULL,
              claimed_runtime_id = NULL,
              finished_at = NULL,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [String(taskId)]
    );
    await db.query(
      `UPDATE work_plans
          SET status = CASE WHEN status = 'failed' THEN 'running' ELSE status END,
              updated_at = NOW()
        WHERE id = $1 AND status IN ('approved', 'running', 'failed')`,
      [task.plan_id]
    );
    await emitAudit('work.task_retried', {
      projectId: task.project_id,
      ticketId: task.ticket_id,
      payload: { taskId: task.id, planId: task.plan_id, actorId },
    });
    return WorkPlanService.normalizeTaskRow(updated.rows?.[0] || task);
  }

  /**
   * Mark a task failed and propagate only to dependents.
   */
  async failTask({
    taskId,
    errorCode = 'TASK_FAILED',
    status = 'failed',
    db = this.db,
  } = {}) {
    const boundedCode = String(errorCode || 'TASK_FAILED').slice(0, 64);
    const result = await db.query(
      `UPDATE work_tasks
          SET status = $2,
              error_code = $3,
              finished_at = NOW(),
              claim_lease_id = NULL,
              claimed_runtime_id = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND status NOT IN ('completed', 'cancelled')
        RETURNING *`,
      [String(taskId), ['failed', 'dead_letter'].includes(status) ? status : 'failed', boundedCode]
    );
    const row = result.rows?.[0];
    if (!row) return null;
    await this.markBlockedDependents({ db });
    await emitAudit('work.task_failed', {
      projectId: row.project_id,
      ticketId: row.ticket_id,
      payload: { taskId: row.id, planId: row.plan_id, errorCode: boundedCode },
    });
    return WorkPlanService.normalizeTaskRow(row);
  }
}

module.exports = new WorkOrchestratorService();
module.exports.WorkOrchestratorService = WorkOrchestratorService;
module.exports.NON_TERMINAL_PLAN_STATUSES = NON_TERMINAL_PLAN_STATUSES;
