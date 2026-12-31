const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { verifyToken, verifyTokenOrAgent } = require('../middleware/auth');
const { requireAnyPermission } = require('../middleware/permissions');
const { forTicketParam } = require('../middleware/agentProjectScope');
const { requireRuntime, requireTicketGrant } = require('../middleware/agentRole');
const { validate } = require('../middleware/validate');
const validators = require('../validators/work');
const WorkPlanService = require('../services/WorkPlanService');
const WorkHandoffService = require('../services/WorkHandoffService');
const WorkOrchestratorService = require('../services/WorkOrchestratorService');
const WorkIntegrationService = require('../services/WorkIntegrationService');
const HarnessRunService = require('../services/HarnessRunService');
const HarnessEventService = require('../services/HarnessEventService');
const ProjectAccessService = require('../services/ProjectAccessService');
const {
  ForbiddenError,
  NotFoundError,
  ConflictError,
  ValidationError,
} = require('../errors/HttpError');


function actorIdOf(req) {
  if (!req.user) return null;
  return req.user.userId ?? req.user.id ?? null;
}

function deny(res, status, code, message) {
  return res.status(status).json({ success: false, error: { code, message } });
}

async function projectForTicket(ticketId) {
  const id = Number(ticketId);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError('ticketId must be a positive integer');
  const result = await pool.query(
    'SELECT project_id FROM tickets WHERE id = $1 AND deleted_at IS NULL',
    [id]
  );
  if (!result.rows?.[0]) throw new NotFoundError('Ticket not found');
  return Number(result.rows[0].project_id);
}

async function assertHumanProject(req, projectId) {
  if (req.agent) throw new ForbiddenError('Human operator required');
  if (!req.user) throw new ForbiddenError('Authentication required');
  const role = req.user.role;
  if (role === 'super_admin') return;
  const userId = actorIdOf(req);
  if (userId == null) throw new ForbiddenError('Human operator required');
  await ProjectAccessService.assertProjectMember(userId, projectId, { role });
}

async function assertTaskBelongsToTicket(task, ticketId) {
  if (String(task.ticket_id) !== String(ticketId)) {
    throw new ForbiddenError('Task does not belong to this ticket');
  }
}

function taskLeaseGuard(req, res, next) {
  if (!req.agent) return next();
  const lease = req.poolLease;
  if (lease) {
    if (String(lease.ticketId) !== String(req.params.ticketId)) {
      return deny(res, 403, 'TASK_LEASE_SCOPE_DENIED', 'Lease is not authorized for this ticket');
    }
    if (req.params.taskId && lease.workTaskId
        && String(lease.workTaskId) !== String(req.params.taskId)) {
      return deny(res, 403, 'TASK_LEASE_SCOPE_DENIED', 'Lease is not authorized for this task');
    }
  }
  return next();
}

async function emitWorkEvent(type, req, payload = {}) {
  try {
    const projectId = req.workProjectId ?? null;
    const ticketId = req.params.ticketId ? Number(req.params.ticketId) : null;
    await HarnessEventService.emit({
      eventId: require('crypto').randomUUID(),
      traceId: require('crypto').randomUUID(),
      projectId,
      ticketId,
      type,
      payload,
    });
  } catch {
    // Best-effort audit; route result remains authoritative.
  }
}

/**
 * @openapi
 * /tickets/{ticketId}/work/status:
 *   get:
 *     tags: [Work]
 *     summary: Read work orchestration status for a ticket
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Work plan/tasks status
 */
router.get(
  '/tickets/:ticketId/work/status',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      const status = await WorkPlanService.getStatus({ ticketId: Number(req.params.ticketId) });
      res.json({ success: true, data: status });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/plans:
 *   get:
 *     tags: [Work]
 *     summary: List versioned work plans for a ticket
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Work plans
 *   post:
 *     tags: [Work]
 *     summary: Create a new pending work plan version (human project member)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       201:
 *         description: Work plan created
 */
router.get(
  '/tickets/:ticketId/work/plans',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      const plans = await WorkPlanService.listPlansForTicket(req.params.ticketId);
      res.json({ success: true, data: plans });
    } catch (error) { next(error); }
  }
);

router.post(
  '/tickets/:ticketId/work/plans',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  validate(validators.createPlanSchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const created = await WorkPlanService.createPlan({
        ticketId: Number(req.params.ticketId),
        projectId,
        actorId: actorIdOf(req),
        actorType: 'human',
        plan: req.body,
      });
      res.status(201).json({ success: true, data: created });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/plans/{planId}/approve:
 *   post:
 *     tags: [Work]
 *     summary: Approve a pending work plan (human project member)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: planId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Work plan approved
 */
router.post(
  '/tickets/:ticketId/work/plans/:planId/approve',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const result = await WorkPlanService.approvePlan({
        planId: req.params.planId,
        ticketId: Number(req.params.ticketId),
        projectId,
        actorId: actorIdOf(req),
        actorType: 'human',
      });
      res.json({ success: true, data: result });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/plans/{planId}/reject:
 *   post:
 *     tags: [Work]
 *     summary: Reject a pending or approved work plan (human project member)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Reject a pending or approved work plan (human project member)
 */
router.post(
  '/tickets/:ticketId/work/plans/:planId/reject',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  validate(validators.rejectPlanSchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const plan = await WorkPlanService.rejectPlan({
        planId: req.params.planId,
        ticketId: Number(req.params.ticketId),
        projectId,
        actorId: actorIdOf(req),
        actorType: 'human',
        reason: req.body?.reason,
      });
      res.json({ success: true, data: plan });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/plans/{planId}/cancel:
 *   post:
 *     tags: [Work]
 *     summary: Cancel a non-terminal work plan (human project member)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Cancel a non-terminal work plan (human project member)
 */
router.post(
  '/tickets/:ticketId/work/plans/:planId/cancel',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const plan = await WorkPlanService.cancelPlan({
        planId: req.params.planId,
        ticketId: Number(req.params.ticketId),
        projectId,
        actorId: actorIdOf(req),
        actorType: 'human',
      });
      res.json({ success: true, data: plan });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/plans/{planId}/revise:
 *   post:
 *     tags: [Work]
 *     summary: Create a new work plan version without mutating approved history
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       201:
 *         description: Create a new work plan version without mutating approved history
 */
router.post(
  '/tickets/:ticketId/work/plans/:planId/revise',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  validate(validators.revisePlanSchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const result = await WorkPlanService.revisePlan({
        planId: req.params.planId,
        ticketId: Number(req.params.ticketId),
        projectId,
        actorId: actorIdOf(req),
        actorType: 'human',
        plan: req.body,
      });
      res.status(201).json({ success: true, data: result });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/work/plans/:planId',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      const plan = await WorkPlanService.getPlan(req.params.planId);
      if (String(plan.ticket_id) !== String(req.params.ticketId)) throw new NotFoundError('Work plan not found');
      const tasks = await WorkPlanService.listTasksForPlan(plan.id);
      res.json({ success: true, data: { plan, tasks } });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/tasks:
 *   get:
 *     tags: [Work]
 *     summary: List work tasks for a ticket
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Work tasks
 */
router.get(
  '/tickets/:ticketId/work/tasks',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      let tasks = await WorkPlanService.listTasksForTicket(req.params.ticketId, {
        planId: req.query.planId || null,
      });
      if (req.poolLease?.workTaskId) {
        tasks = tasks.filter((task) => String(task.id) === String(req.poolLease.workTaskId));
      }
      res.json({ success: true, data: tasks });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/work/tasks/:taskId',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      res.json({ success: true, data: task });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/work/tasks/:taskId/context',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      const tasks = await WorkPlanService.listTasksForPlan(task.plan_id);
      const dependencyKeys = new Set(task.depends_on || []);
      const dependencyIds = tasks
        .filter((candidate) => dependencyKeys.has(candidate.task_key))
        .map((candidate) => candidate.id);
      const handoffs = dependencyIds.length > 0
        ? await WorkHandoffService.latestForTasks(dependencyIds)
        : [];
      res.json({
        success: true,
        data: {
          task,
          dependencyContext: WorkHandoffService.curateDependentContext
            ? WorkHandoffService.curateDependentContext(handoffs)
            : handoffs,
        },
      });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/work/tasks/:taskId/handoffs',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      const handoffs = await WorkHandoffService.listForTask(task.id);
      res.json({ success: true, data: handoffs });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/work/handoffs',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      if (!req.agent) await assertHumanProject(req, projectId);
      let handoffs = await WorkHandoffService.listForTicket(req.params.ticketId);
      if (req.poolLease?.workTaskId) {
        handoffs = handoffs.filter((row) => String(row.task_id) === String(req.poolLease.workTaskId));
      }
      res.json({ success: true, data: handoffs });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/tasks/{taskId}/handoff:
 *   post:
 *     tags: [Work]
 *     summary: Record a validated append-only task handoff artifact
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       201:
 *         description: Handoff recorded
 */
router.post(
  '/tickets/:ticketId/work/tasks/:taskId/handoff',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  validate(validators.handoffSchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      if (req.agent) {
        if (req.poolLease?.workTaskId
            && String(req.poolLease.workTaskId) !== String(task.id)) {
          return deny(res, 403, 'TASK_LEASE_SCOPE_DENIED', 'Lease is not authorized for this task');
        }
        if (!req.poolLease || !req.poolLease.workTaskId) {
          if (!req.runtime || !task.claimed_runtime_id
              || String(task.claimed_runtime_id) !== String(req.runtime.id)) {
            throw new ForbiddenError('Task runtime is not authorized to hand off this task');
          }
        }
        if (req.runtime && task.runtime_role && req.runtime.role !== task.runtime_role) {
          throw new ForbiddenError('Task runtime role cannot hand off this task');
        }
        if (!['running', 'completed'].includes(task.status)) {
          throw new ConflictError('Task is not running');
        }
      } else {
        await assertHumanProject(req, projectId);
      }
      const recorded = await WorkHandoffService.recordHandoff({
        task,
        attempt: req.body?.attempt ?? task.attempts,
        payload: req.body,
      });
      await emitWorkEvent('work.handoff_recorded', req, {
        taskId: task.id,
        planId: task.plan_id,
        attempt: recorded.handoff.attempt,
        schemaVersion: recorded.handoff.schemaVersion,
        checksum: recorded.checksum,
        status: recorded.handoff.status,
        findingCount: recorded.handoff.findings.length,
      });
      res.status(201).json({
        success: true,
        data: {
          id: recorded.row?.id || null,
          taskId: recorded.handoff.taskId,
          attempt: recorded.handoff.attempt,
          schemaVersion: recorded.handoff.schemaVersion,
          checksum: recorded.checksum,
          status: recorded.handoff.status,
          createdAt: recorded.row?.created_at || null,
        },
      });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/tasks/{taskId}/run:
 *   post:
 *     tags: [Work]
 *     summary: Start a durable task run on the claimed task's fresh lease
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       201:
 *         description: Task harness run created
 */
router.post(
  '/tickets/:ticketId/work/tasks/:taskId/run',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  validate(validators.taskRunSchema),
  async (req, res, next) => {
    try {
      if (!req.agent || !req.runtime) throw new ForbiddenError('Runtime credential required');
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      if (req.poolLease?.workTaskId
          && String(req.poolLease.workTaskId) !== String(task.id)) {
        return deny(res, 403, 'TASK_LEASE_SCOPE_DENIED', 'Lease is not authorized for this task');
      }
      const run = await HarnessRunService.startTaskRun({
        taskId: task.id,
        runtimeId: req.runtime.id,
        branch: req.body?.branch || task.branch,
        baseSha: req.body?.baseSha ?? task.base_sha ?? null,
        workspacePath: req.body?.workspacePath ?? null,
        sessionId: req.body?.sessionId ?? null,
        provider: req.body?.provider ?? null,
        model: req.body?.model ?? null,
        providerBaseUrl: req.body?.providerBaseUrl ?? null,
        providerRegion: req.body?.providerRegion ?? null,
        repoProfileId: req.body?.repoProfileId ?? null,
        repoProfileVersion: req.body?.repoProfileVersion ?? null,
      });
      req.workProjectId = run.project_id;
      await emitWorkEvent('work.task_started', req, {
        taskId: task.id,
        planId: task.plan_id,
        runId: run.id,
        attempt: task.attempts,
      });
      res.status(201).json({ success: true, data: run });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/tasks/{taskId}/heartbeat:
 *   post:
 *     tags: [Work]
 *     summary: Renew a task-bound run lease and heartbeat (task runtime)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Renew a task-bound run lease and heartbeat (task runtime)
 */
router.post(
  '/tickets/:ticketId/work/tasks/:taskId/heartbeat',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer', 'planner'),
  taskLeaseGuard,
  validate(validators.heartbeatSchema),
  async (req, res, next) => {
    try {
      if (!req.agent || !req.runtime) throw new ForbiddenError('Runtime credential required');
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      if (req.poolLease?.workTaskId
          && String(req.poolLease.workTaskId) !== String(task.id)) {
        return deny(res, 403, 'TASK_LEASE_SCOPE_DENIED', 'Lease is not authorized for this task');
      }
      const lease = await HarnessRunService.renewTaskLease({
        workTaskId: task.id,
        runId: req.body.runId,
        runtimeId: req.runtime.id,
        ttlSeconds: req.body.ttlSeconds,
      });
      if (!lease) {
        return res.status(409).json({
          success: false,
          error: { code: 'TASK_LEASE_LOST', message: 'Task lease is not held by this run' },
        });
      }
      const run = await HarnessRunService.heartbeat(req.body.runId, {
        runtimeId: req.runtime.id,
      });
      res.json({ success: true, data: { lease, run } });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/tasks/{taskId}/claim:
 *   post:
 *     tags: [Work]
 *     summary: Claim a ready task through fg-155 admission (human project member)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       201:
 *         description: Claim a ready task through fg-155 admission (human project member)
 */
router.post(
  '/tickets/:ticketId/work/tasks/:taskId/claim',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      const PoolSchedulerService = require('../services/PoolSchedulerService');
      const lease = await PoolSchedulerService.claimTaskLease({
        taskId: task.id,
        planId: task.plan_id,
        ticketId: Number(req.params.ticketId),
        projectId,
        runtimeRole: task.runtime_role,
      });
      if (!lease) {
        return res.status(409).json({
          success: false,
          error: { code: 'TASK_CLAIM_DENIED', message: 'Task is not eligible for a fresh lease' },
        });
      }
      res.status(201).json({ success: true, data: lease });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/plans/{planId}/integrate:
 *   post:
 *     tags: [Work]
 *     summary: Run deterministic backend task integration and combined verification
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Run deterministic backend task integration and combined verification
 */
router.post(
  '/tickets/:ticketId/work/plans/:planId/integrate',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  validate(validators.integrationRequestSchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const plan = await WorkPlanService.getPlan(req.params.planId);
      if (String(plan.ticket_id) !== String(req.params.ticketId)) throw new NotFoundError('Work plan not found');
      const result = await WorkIntegrationService.integrate({
        ticketId: Number(req.params.ticketId),
        planId: plan.id,
        actorId: actorIdOf(req),
        actorType: 'human',
      });
      res.json({ success: true, data: result });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/approvals:
 *   get:
 *     tags: [Work]
 *     summary: List bounded work plan/task/integration approval records for a ticket
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: limit
 *         required: false
 *         schema: { type: integer, minimum: 1, maximum: 200 }
 *       - in: query
 *         name: taskId
 *         required: false
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Bounded work plan/task/integration approval rows
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: array
 *                   items: { $ref: '#/components/schemas/WorkApproval' }
 */
router.get(
  '/tickets/:ticketId/work/approvals',
  verifyToken,
  requireAnyPermission('PROJECT_READ', 'TICKET_READ'),
  validate(validators.approvalsQuerySchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const approvals = await WorkPlanService.listApprovalsForTicket(req.params.ticketId, {
        limit: req.query.limit,
        taskId: req.query.taskId || null,
      });
      res.json({ success: true, data: approvals });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/tasks/{taskId}/approvals:
 *   post:
 *     tags: [Work]
 *     summary: Record a human task head-SHA approval or rejection
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       201:
 *         description: Record a human task head-SHA approval or rejection
 */
router.post(
  '/tickets/:ticketId/work/tasks/:taskId/approvals',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  validate(validators.taskApprovalSchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const task = await WorkPlanService.getTask(req.params.taskId);
      await assertTaskBelongsToTicket(task, req.params.ticketId);
      // A declared-scope approval accepted before the first claim has no
      // attempt yet (attempts = 0); send null instead of an invalid 0.
      const taskAttempts = Number(task.attempts || 0);
      const approval = await WorkPlanService.approveTaskHead({
        ticketId: Number(req.params.ticketId),
        taskId: task.id,
        scopeType: req.body?.scopeType || 'task',
        headSha: req.body?.headSha || null,
        attempt: req.body?.attempt ?? (taskAttempts > 0 ? taskAttempts : null),
        decision: req.body.decision,
        actorId: actorIdOf(req),
        actorType: 'human',
        reason: req.body?.reason || null,
        projectId,
      });
      if (req.body.decision === 'approve') {
        await WorkIntegrationService.onTaskApproved({ taskId: task.id }).catch(() => {});
      }
      res.status(201).json({ success: true, data: approval });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/integration/approvals:
 *   post:
 *     tags: [Work]
 *     summary: Record a human integration head-SHA approval or rejection
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       201:
 *         description: Record a human integration head-SHA approval or rejection
 */
router.post(
  '/tickets/:ticketId/work/integration/approvals',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  validate(validators.integrationApprovalSchema),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const plan = req.body?.planId
        ? await WorkPlanService.getPlan(req.body.planId)
        : await WorkPlanService.getActivePlanForTicket(Number(req.params.ticketId));
      if (!plan || String(plan.ticket_id) !== String(req.params.ticketId)) {
        throw new NotFoundError('Work plan not found');
      }
      const approval = await WorkPlanService.approveTaskHead({
        ticketId: Number(req.params.ticketId),
        planId: plan.id,
        scopeType: 'integration',
        headSha: req.body.headSha,
        decision: req.body.decision,
        actorId: actorIdOf(req),
        actorType: 'human',
        reason: req.body?.reason || null,
        projectId,
      });
      const status = approval.decision === 'approve' ? 'running' : 'failed';
      await pool.query(
        `UPDATE work_plans
            SET status = CASE WHEN status = 'integrating' THEN $2 ELSE status END,
                error_code = CASE WHEN $2 = 'running' THEN NULL ELSE 'INTEGRATION_REJECTED' END,
                updated_at = NOW()
          WHERE id = $1`,
        [plan.id, status]
      );
      res.status(201).json({ success: true, data: approval });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/work/tasks/{taskId}/retry:
 *   post:
 *     tags: [Work]
 *     summary: Retry a failed/blocked work task (human project member)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Retry a failed/blocked work task (human project member)
 */
router.post(
  '/tickets/:ticketId/work/tasks/:taskId/retry',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const task = await WorkOrchestratorService.retryTask({
        taskId: req.params.taskId,
        actorId: actorIdOf(req),
        actorType: 'human',
        ticketId: Number(req.params.ticketId),
        projectId,
      });
      res.json({ success: true, data: task });
    } catch (error) { next(error); }
  }
);

router.post(
  '/tickets/:ticketId/work/tick',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  async (req, res, next) => {
    try {
      const projectId = await projectForTicket(req.params.ticketId);
      await assertHumanProject(req, projectId);
      const result = await WorkOrchestratorService.tick({});
      res.json({ success: true, data: result });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /projects/{projectId}/work/plans:
 *   get:
 *     tags: [Work]
 *     summary: List work plans for a project
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Project work plans
 */
/**
 * @openapi
 * /projects/{projectId}/work/plans:
 *   get:
 *     tags: [Work]
 *     summary: List work plans for a project
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: List work plans for a project
 */
router.get(
  '/projects/:projectId/work/plans',
  verifyToken,
  requireAnyPermission('PROJECT_READ', 'TICKET_READ'),
  async (req, res, next) => {
    try {
      const projectId = Number(req.params.projectId);
      await assertHumanProject(req, projectId);
      const plans = await WorkPlanService.listPlansForProject(projectId, {
        limit: req.query.limit,
        status: req.query.status || null,
      });
      res.json({ success: true, data: plans });
    } catch (error) { next(error); }
  }
);

/**
 * @openapi
 * /projects/{projectId}/work/status:
 *   get:
 *     tags: [Work]
 *     summary: Read work orchestration status for a project
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Read work orchestration status for a project
 */
router.get(
  '/projects/:projectId/work/status',
  verifyToken,
  requireAnyPermission('PROJECT_READ', 'TICKET_READ'),
  async (req, res, next) => {
    try {
      const projectId = Number(req.params.projectId);
      await assertHumanProject(req, projectId);
      const status = await WorkPlanService.getStatus({ projectId });
      res.json({ success: true, data: status });
    } catch (error) { next(error); }
  }
);

router.post(
  '/projects/:projectId/work/tick',
  verifyToken,
  requireAnyPermission('TICKET_UPDATE', 'PROJECT_UPDATE'),
  async (req, res, next) => {
    try {
      const projectId = Number(req.params.projectId);
      await assertHumanProject(req, projectId);
      const result = await WorkOrchestratorService.tick({});
      res.json({ success: true, data: result });
    } catch (error) { next(error); }
  }
);

module.exports = router;
