const crypto = require('crypto');
const { pool } = require('../db');
const WorkPlanService = require('./WorkPlanService');
const WorkGraphService = require('./WorkGraphService');
const WorkConflictService = require('./WorkConflictService');
const WorkHandoffService = require('./WorkHandoffService');
const WorkOrchestratorService = require('./WorkOrchestratorService');
const { phaseForStatusSql } = require('../constants/ticketPhases');
const { ValidationError, ConflictError, ForbiddenError, NotFoundError } = require('../errors/HttpError');

/**
 * fg-40 FR6/FR7/FR9/FR10: deterministic backend integrator.
 *
 * The integrator is a service actor, never a runtime role. It validates each
 * completed task's handoff and verification evidence, checks actual diff
 * paths against declared scopes and sibling diffs, enforces human head-SHA
 * approval for baseline/risky paths, merges in dependency order through an
 * injectable git driver, runs combined verification, and records evidence for
 * the existing review path. It never calls provider merge or bypasses
 * review/merge-queue/autonomy gates.
 */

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
    // Best effort.
  }
}

function handoffPayload(row) {
  if (!row) return null;
  const payload = row.payload;
  if (payload && typeof payload === 'object') return payload;
  if (typeof payload === 'string') {
    try { return JSON.parse(payload); } catch { return null; }
  }
  return null;
}

function changedPathsOf(handoff) {
  const diff = handoff?.diffSummary || {};
  if (Array.isArray(diff.files)) return diff.files.map((file) => file.path);
  if (Array.isArray(diff.paths)) return diff.paths;
  return [];
}

function unavailableDriverError() {
  const error = new Error(
    'Work integration git/verification driver is not configured; set a driver or WORK_INTEGRATION_DRIVER_MODULE'
  );
  error.code = 'INTEGRATOR_UNAVAILABLE';
  return error;
}

function loadConfiguredDriver() {
  const modulePath = process.env.WORK_INTEGRATION_DRIVER_MODULE;
  if (!modulePath) return null;
  return require(modulePath);
}

class WorkIntegrationService {
  constructor({
    db = pool,
    planService = WorkPlanService,
    graph = WorkGraphService,
    conflict = WorkConflictService,
    handoffService = WorkHandoffService,
    orchestrator = WorkOrchestratorService,
    gitDriver = null,
    verificationDriver = null,
  } = {}) {
    this.db = db;
    this.planService = planService;
    this.graph = graph;
    this.conflict = conflict;
    this.handoffService = handoffService;
    this.orchestrator = orchestrator;
    this._gitDriver = gitDriver;
    this._verificationDriver = verificationDriver;
  }

  getGitDriver() {
    if (this._gitDriver) return this._gitDriver;
    const configured = loadConfiguredDriver();
    if (configured && typeof configured.integrate === 'function') {
      this._gitDriver = configured;
      return this._gitDriver;
    }
    return null;
  }

  getVerificationDriver() {
    if (this._verificationDriver) return this._verificationDriver;
    const configured = loadConfiguredDriver();
    if (configured && typeof configured.verify === 'function') {
      this._verificationDriver = configured;
      return this._verificationDriver;
    }
    return null;
  }

  /**
   * Validate one completed task handoff independently (FR7/FR6/FR9).
   */
  async verifyTaskHandoff({ task, plan, handoff, db = this.db } = {}) {
    const payload = handoffPayload(handoff);
    if (!payload) {
      return { ok: false, reason: 'HANDOFF_MISSING' };
    }
    if (String(payload.taskId) !== String(task.id)) {
      return { ok: false, reason: 'HANDOFF_TASK_MISMATCH' };
    }
    if (String(payload.role || '').toLowerCase() !== String(task.role || '').toLowerCase()) {
      return { ok: false, reason: 'HANDOFF_ROLE_MISMATCH' };
    }
    if (Number(payload.attempt) < Number(task.attempts || 0)) {
      return { ok: false, reason: 'HANDOFF_STALE_ATTEMPT' };
    }
    if (payload.status !== 'succeeded') {
      return { ok: false, reason: 'TASK_CALLED_FAILED' };
    }
    if (!payload.verification || payload.verification.passed !== true) {
      return { ok: false, reason: 'TASK_VERIFICATION_FAILED' };
    }
    const failedCheck = (payload.verification.checks || [])
      .find((check) => check && check.status === 'failed');
    if (failedCheck) {
      return { ok: false, reason: 'TASK_VERIFICATION_FAILED', failedCheck: failedCheck.name };
    }
    const paths = changedPathsOf(payload);
    const runtimeRole = task.runtime_role || WorkPlanService.mapTaskRole(task.role);
    if (runtimeRole !== 'worker' && paths.length > 0) {
      return { ok: false, reason: 'READ_ONLY_ROLE_WROTE_FILES' };
    }
    if (runtimeRole === 'worker') {
      const scopeCheck = this.conflict.validateDiffWithinScope(paths, task.write_scope || []);
      if (!scopeCheck.ok) {
        return { ok: false, reason: 'DIFF_OUTSIDE_SCOPE', outside: scopeCheck.outside };
      }
    }
    const risk = await this.planService.requiresRiskyApproval({
      projectId: plan.project_id,
      paths,
      scopes: task.write_scope || [],
      db,
    });
    if (risk.requiresApproval) {
      const approved = await this.planService.hasApproval({
        taskId: task.id,
        headSha: payload.headSha,
        attempt: Number(payload.attempt),
        planVersion: plan.version,
        scopeType: 'task',
        db,
      });
      if (!approved) {
        return {
          ok: false,
          reason: 'HEAD_APPROVAL_REQUIRED',
          requiresApproval: true,
          hits: risk.hits,
          headSha: payload.headSha,
        };
      }
    }
    return { ok: true, payload, paths, risk };
  }

  async markTaskNeedsApproval({ task, errorCode = 'APPROVAL_REQUIRED', db = this.db } = {}) {
    if (!task?.id) return;
    await db.query(
      `UPDATE work_tasks
          SET status = 'awaiting_approval',
              error_code = $2,
              updated_at = NOW()
        WHERE id = $1
          AND status NOT IN ('completed', 'failed', 'cancelled', 'dead_letter')`,
      [task.id, String(errorCode).slice(0, 64)]
    );
  }

  async onTaskApproved({ taskId, db = this.db } = {}) {
    if (!taskId) return null;
    const result = await db.query(
      `UPDATE work_tasks
          SET status = 'pending',
              error_code = NULL,
              updated_at = NOW()
        WHERE id = $1 AND status = 'awaiting_approval'
        RETURNING *`,
      [String(taskId)]
    );
    return result.rows?.[0] || null;
  }

  async _failPlan({ plan, errorCode, errorMessage = null, db = this.db } = {}) {
    await db.query(
      `UPDATE work_plans
          SET status = 'failed',
              error_code = $2,
              error_message = $3,
              updated_at = NOW()
        WHERE id = $1
          AND status NOT IN ('completed', 'cancelled', 'rejected')`,
      [plan.id, String(errorCode).slice(0, 64), errorMessage == null ? null : String(errorMessage).slice(0, 500)]
    );
  }

  /**
   * Integrate completed tasks in dependency order, verify the combined head,
   * and hand the ticket branch to the existing review path.
   */
  async integrate({
    ticketId,
    planId = null,
    actorId = null,
    actorType = 'human',
    db = this.db,
    env = process.env,
    gitDriver = null,
    verificationDriver = null,
  } = {}) {
    WorkPlanService.assertEnabled(env);
    if (!ticketId && !planId) throw new ValidationError('ticketId or planId is required');
    const plan = planId
      ? await this.planService.getPlan(planId, { db })
      : await this.planService.getActivePlanForTicket(ticketId, { db });
    if (!plan) throw new NotFoundError('No work plan found for integration');
    if (ticketId != null && String(plan.ticket_id) !== String(ticketId)) {
      throw new ForbiddenError('Work plan does not belong to this ticket');
    }
    if (!['approved', 'running', 'integrating'].includes(plan.status)) {
      throw new ConflictError(`Work plan is ${plan.status} and cannot be integrated`);
    }
    const tasks = await this.planService.listTasksForPlan(plan.id, { db });
    if (tasks.length === 0) throw new ConflictError('Work plan has no tasks');
    const ordered = this.graph.topologicalOrder(tasks.map((task) => ({
      ...task,
      taskKey: task.task_key,
      dependsOn: task.depends_on || [],
    })));
    const statusByKey = new Map(tasks.map((task) => [task.task_key, task.status]));
    const incomplete = ordered.filter((task) => statusByKey.get(task.taskKey) !== 'completed');
    if (incomplete.length > 0) {
      await emitAudit('work.integration_failed', {
        projectId: plan.project_id,
        ticketId: plan.ticket_id,
        payload: {
          planId: plan.id,
          reason: 'TASKS_INCOMPLETE',
          incompleteCount: incomplete.length,
        },
      });
      return {
        integrated: false,
        reason: 'TASKS_INCOMPLETE',
        incomplete: incomplete.map((task) => task.taskKey),
        escalated: false,
      };
    }

    const taskById = new Map(tasks.map((task) => [String(task.id), task]));
    const handoffs = await this.handoffService.latestForTasks(tasks.map((task) => task.id), { db });
    const handoffByTaskId = new Map(handoffs.map((row) => [String(row.task_id), row]));
    const verifiedPayloads = new Map();
    const allPaths = [];
    let integrationHeadPrecomputed = null;

    for (const orderedTask of ordered) {
      const task = taskById.get(String(orderedTask.id)) || tasks.find((t) => t.task_key === orderedTask.taskKey);
      const handoff = handoffByTaskId.get(String(task.id));
      const verification = await this.verifyTaskHandoff({ task, plan, handoff, db });
      if (!verification.ok) {
        if (verification.requiresApproval) {
          await this.markTaskNeedsApproval({ task, errorCode: 'APPROVAL_REQUIRED', db });
          await db.query(
            `UPDATE work_plans
                SET status = 'integrating',
                    error_code = 'INTEGRATION_APPROVAL_REQUIRED',
                    updated_at = NOW()
              WHERE id = $1`,
            [plan.id]
          );
          return {
            integrated: false,
            reason: 'HEAD_APPROVAL_REQUIRED',
            taskId: task.id,
            taskKey: task.task_key,
            headSha: verification.headSha,
            hits: verification.hits || [],
            escalated: true,
          };
        }
        await this.orchestrator.failTask({
          taskId: task.id,
          errorCode: verification.reason,
          db,
        }).catch(() => {});
        await emitAudit('work.integration_failed', {
          projectId: plan.project_id,
          ticketId: plan.ticket_id,
          payload: { planId: plan.id, taskId: task.id, reason: verification.reason },
        });
        return {
          integrated: false,
          reason: verification.reason,
          taskId: task.id,
          taskKey: task.task_key,
          escalated: false,
        };
      }
      verifiedPayloads.set(String(task.id), { task, payload: verification.payload, paths: verification.paths });
      allPaths.push(...verification.paths);
    }

    // Actual-diff overlap detection between independent tasks. A dependent
    // task may legitimately touch the same file after its dependency; two
    // independent tasks touching the same path must be escalated.
    for (let i = 0; i < ordered.length; i += 1) {
      for (let j = i + 1; j < ordered.length; j += 1) {
        const aSelf = taskById.get(String(ordered[i].id));
        const bSelf = taskById.get(String(ordered[j].id));
        const a = verifiedPayloads.get(String(aSelf.id));
        const b = verifiedPayloads.get(String(bSelf.id));
        if (!a || !b) continue;
        const aDeps = this.graph.dependentTasks(tasks.map((task) => ({
          ...task,
          taskKey: task.task_key,
          dependsOn: task.depends_on || [],
        })), aSelf.task_key);
        const bDeps = this.graph.dependentTasks(tasks.map((task) => ({
          ...task,
          taskKey: task.task_key,
          dependsOn: task.depends_on || [],
        })), bSelf.task_key);
        if (aDeps.includes(bSelf.task_key) || bDeps.includes(aSelf.task_key)) continue;
        const overlap = a.paths.filter((path) => b.paths.includes(path));
        if (overlap.length > 0) {
          await this._failPlan({
            plan,
            errorCode: 'CONFLICT_OVERLAP',
            errorMessage: `overlapping task diffs: ${overlap.sort().join(', ')}`,
            db,
          });
          await emitAudit('work.conflict_escalated', {
            projectId: plan.project_id,
            ticketId: plan.ticket_id,
            payload: {
              planId: plan.id,
              tasks: [aSelf.task_key, bSelf.task_key],
              paths: overlap.slice(0, 50),
              reason: 'DIFF_OVERLAP',
            },
          });
          return {
            integrated: false,
            reason: 'CONFLICT_OVERLAP',
            paths: overlap,
            tasks: [aSelf.task_key, bSelf.task_key],
            escalated: true,
          };
        }
      }
    }

    const driver = gitDriver || this.getGitDriver();
    if (!driver || typeof driver.integrate !== 'function') {
      const error = unavailableDriverError();
      await this._failPlan({ plan, errorCode: error.code, errorMessage: error.message, db });
      throw error;
    }

    let integrationResult;
    try {
      integrationResult = await driver.integrate({
        projectId: plan.project_id,
        ticketId: plan.ticket_id,
        planId: plan.id,
        planVersion: plan.version,
        integrationBranch: plan.graph?.integrationBranch || plan.integration_branch,
        baseBranch: plan.graph?.baseBranch || plan.base_branch,
        tasks: ordered.map((orderedTask) => {
          const task = taskById.get(String(orderedTask.id)) || tasks.find((t) => t.task_key === orderedTask.taskKey);
          const verified = verifiedPayloads.get(String(task.id));
          return {
            id: task.id,
            taskKey: task.task_key,
            branch: verified.payload.branch,
            headSha: verified.payload.headSha,
            baseBranch: task.base_branch,
            baseSha: task.base_sha,
            role: task.role,
            writeScope: task.write_scope,
            diffPaths: verified.paths,
          };
        }),
      });
    } catch (error) {
      const code = error?.code === 'MERGE_CONFLICT' ? 'MERGE_CONFLICT' : 'INTEGRATION_FAILED';
      await this._failPlan({
        plan,
        errorCode: code,
        errorMessage: error.message,
        db,
      });
      await emitAudit(code === 'MERGE_CONFLICT' ? 'work.conflict_escalated' : 'work.integration_failed', {
        projectId: plan.project_id,
        ticketId: plan.ticket_id,
        payload: { planId: plan.id, reason: code },
      });
      return {
        integrated: false,
        reason: code,
        escalated: code === 'MERGE_CONFLICT',
      };
    }

    if (!integrationResult || !integrationResult.headSha) {
      await this._failPlan({
        plan,
        errorCode: 'INTEGRATION_FAILED',
        errorMessage: 'git driver did not return an integration head SHA',
        db,
      });
      return { integrated: false, reason: 'INTEGRATION_FAILED', escalated: false };
    }
    if (integrationResult.status === 'conflict' || (integrationResult.conflicts && integrationResult.conflicts.length > 0)) {
      await this._failPlan({
        plan,
        errorCode: 'MERGE_CONFLICT',
        errorMessage: 'task branches conflict during integration',
        db,
      });
      await emitAudit('work.conflict_escalated', {
        projectId: plan.project_id,
        ticketId: plan.ticket_id,
        payload: {
          planId: plan.id,
          reason: 'MERGE_CONFLICT',
          conflicts: Array.isArray(integrationResult.conflicts)
            ? integrationResult.conflicts.slice(0, 50)
            : [],
        },
      });
      return {
        integrated: false,
        reason: 'MERGE_CONFLICT',
        escalated: true,
        conflicts: integrationResult.conflicts || [],
      };
    }
    const integrationHeadSha = String(integrationResult.headSha).toLowerCase();
    if (!/^[0-9a-f]{7,64}$/.test(integrationHeadSha)) {
      await this._failPlan({ plan, errorCode: 'INTEGRATION_FAILED', errorMessage: 'invalid integration head SHA', db });
      return { integrated: false, reason: 'INTEGRATION_FAILED', escalated: false };
    }
    integrationHeadPrecomputed = integrationHeadSha;
    const integrationPaths = Array.isArray(integrationResult.diffPaths)
      ? integrationResult.diffPaths
      : allPaths;
    const integrationRisk = await this.planService.requiresRiskyApproval({
      projectId: plan.project_id,
      paths: integrationPaths,
      db,
    });
    if (integrationRisk.requiresApproval) {
      const approved = await this.planService.hasApproval({
        ticketId: plan.ticket_id,
        headSha: integrationHeadPrecomputed,
        scopeType: 'integration',
        db,
      });
      if (!approved) {
        await db.query(
          `UPDATE work_plans
              SET status = 'integrating',
                  error_code = 'INTEGRATION_APPROVAL_REQUIRED',
                  updated_at = NOW()
            WHERE id = $1`,
          [plan.id]
        );
        await emitAudit('work.approval_required', {
          projectId: plan.project_id,
          ticketId: plan.ticket_id,
          payload: {
            planId: plan.id,
            scopeType: 'integration',
            headSha: integrationHeadPrecomputed,
          },
        });
        return {
          integrated: false,
          reason: 'INTEGRATION_APPROVAL_REQUIRED',
          headSha: integrationHeadPrecomputed,
          hits: integrationRisk.hits,
          escalated: true,
        };
      }
    }

    const verifier = verificationDriver || this.getVerificationDriver();
    let verificationReport;
    if (!verifier || typeof verifier.verify !== 'function') {
      await this._failPlan({
        plan,
        errorCode: 'VERIFIER_UNAVAILABLE',
        errorMessage: 'combined verification driver is not configured',
        db,
      });
      await emitAudit('work.integration_failed', {
        projectId: plan.project_id,
        ticketId: plan.ticket_id,
        payload: { planId: plan.id, reason: 'VERIFIER_UNAVAILABLE', headSha: integrationHeadPrecomputed },
      });
      return {
        integrated: false,
        reason: 'VERIFIER_UNAVAILABLE',
        headSha: integrationHeadPrecomputed,
        escalated: true,
      };
    }
    try {
      verificationReport = await verifier.verify({
        projectId: plan.project_id,
        ticketId: plan.ticket_id,
        planId: plan.id,
        headSha: integrationHeadPrecomputed,
        integrationBranch: plan.graph?.integrationBranch || plan.integration_branch,
        diffPaths: integrationPaths,
        tasks: ordered.map((task) => task.task_key),
      });
    } catch (error) {
      verificationReport = { passed: false, checks: [{ name: 'combined', status: 'failed', error: error.message }] };
    }
    if (!verificationReport || verificationReport.passed !== true) {
      await this._failPlan({
        plan,
        errorCode: 'COMBINED_VERIFICATION_FAILED',
        errorMessage: 'combined integration verification failed',
        db,
      });
      await emitAudit('work.integration_failed', {
        projectId: plan.project_id,
        ticketId: plan.ticket_id,
        payload: {
          planId: plan.id,
          reason: 'COMBINED_VERIFICATION_FAILED',
          headSha: integrationHeadPrecomputed,
          checks: Array.isArray(verificationReport?.checks)
            ? verificationReport.checks.slice(0, 20).map((c) => ({ name: c.name, status: c.status }))
            : [],
        },
      });
      return {
        integrated: false,
        reason: 'COMBINED_VERIFICATION_FAILED',
        headSha: integrationHeadPrecomputed,
        checks: verificationReport?.checks || [],
        escalated: true,
      };
    }

    const integrationBranch = integrationResult.integrationBranch
      || plan.graph?.integrationBranch
      || plan.integration_branch
      || `vibecode/ticket-${plan.ticket_id}/integration`;
    const integrationEvidence = {
      headSha: integrationHeadPrecomputed,
      branch: integrationBranch,
      diffPaths: integrationPaths.slice(0, 200),
      verification: {
        passed: true,
        checks: Array.isArray(verificationReport.checks)
          ? verificationReport.checks.slice(0, 30).map((check) => ({
            name: String(check.name || '').slice(0, 200),
            status: String(check.status || '').slice(0, 20),
          }))
          : [],
      },
      integratedAt: new Date().toISOString(),
      actorId: actorId == null ? null : String(actorId),
      actorType: actorType === 'human' ? 'human' : 'service',
    };
    const graph = plan.graph || { tasks: [] };
    const updatedGraph = { ...graph, integration: integrationEvidence };
    await db.query(
      `UPDATE work_plans
          SET status = 'completed',
              graph = $2::jsonb,
              error_code = NULL,
              error_message = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND status NOT IN ('cancelled', 'rejected')`,
      [plan.id, JSON.stringify(updatedGraph)]
    );
    await db.query(
      `UPDATE tickets
          SET branch_name = COALESCE(NULLIF(BTRIM(branch_name), ''), $2),
              status = CASE
                WHEN status IN ('backlog', 'in_progress') THEN 'review'
                ELSE status
              END,
              phase = CASE
                WHEN status IN ('backlog', 'in_progress') THEN ${phaseForStatusSql('review')}
                ELSE phase
              END,
              updated_at = NOW()
        WHERE id = $1 AND status <> 'done'`,
      [plan.ticket_id, integrationBranch]
    );
    await emitAudit('work.integration_completed', {
      projectId: plan.project_id,
      ticketId: plan.ticket_id,
      payload: {
        planId: plan.id,
        headSha: integrationHeadPrecomputed,
        branch: integrationBranch,
        taskCount: tasks.length,
      },
    });
    return {
      integrated: true,
      planId: plan.id,
      ticketId: plan.ticket_id,
      branch: integrationBranch,
      headSha: integrationHeadPrecomputed,
      diffPaths: integrationPaths,
      verification: integrationEvidence.verification,
      evidence: integrationEvidence,
    };
  }
}

module.exports = new WorkIntegrationService();
module.exports.WorkIntegrationService = WorkIntegrationService;
module.exports.changedPathsOf = changedPathsOf;
module.exports.handoffPayload = handoffPayload;
