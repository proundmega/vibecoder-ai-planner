const express = require('express');
const router = express.Router();
const HarnessRunService = require('../services/HarnessRunService');
const HarnessBudgetService = require('../services/HarnessBudgetService');
const HarnessAuditService = require('../services/HarnessAuditService');
const HarnessUsageService = require('../services/HarnessUsageService');
const HarnessEventService = require('../services/HarnessEventService');
const PermissionService = require('../services/PermissionService');
const { pool } = require('../db');
const { verifyToken, verifyTokenOrAgent } = require('../middleware/auth');
const { forRunParam, forTicketParam, forBodyTicket, selfAgentOnly } = require('../middleware/agentProjectScope');
const {
  requireRuntime,
  requireRole,
  requireTicketGrant,
  requireBodyGrant,
  requireRunGrant,
} = require('../middleware/agentRole');
const { validate } = require('../middleware/validate');
const { forceCleanRestartSchema } = require('../validators/fleetHealth');
const { ForbiddenError, NotFoundError, ConflictError } = require('../errors/HttpError');
const logger = require('../utils/logger');

/**
 * Agent-facing durable harness run API (fg-33).
 *
 * Agents persist the run before starting side effects and record a checkpoint
 * after each step. Operators can read run state with a normal JWT, scoped to
 * the ticket's project.
 */

function requireRuntimeActor(req) {
  if (!req.agent || !req.runtime || !req.runtime.id) {
    throw new ForbiddenError('Agent runtime required');
  }
  return req.runtime.id;
}

function actorOf(req) {
  return { runtimeId: requireRuntimeActor(req) };
}

function actorIdOf(req) {
  return requireRuntimeActor(req);
}

// Service helpers take the runtime identity for every agent call.
function runActorArg(req) {
  return { runtimeId: requireRuntimeActor(req) };
}

const OPERATOR_ROLES = new Set(['super_admin', 'project_admin', 'member']);

async function assertProjectAccess(run, userId) {
  const access = await pool.query(
    `SELECT p.owner_id,
            EXISTS (
              SELECT 1 FROM project_memberships pm
              WHERE pm.project_id = p.id AND pm.user_id = $2
            ) AS is_member
     FROM tickets t
     JOIN projects p ON p.id = t.project_id
     WHERE t.id = $1`,
    [run.ticket_id, userId]
  );

  if (access.rows.length === 0) {
    throw new NotFoundError('Ticket not found');
  }

  const { owner_id: ownerId, is_member: isMember } = access.rows[0];
  if (String(ownerId) !== String(userId) && !isMember) {
    throw new ForbiddenError('Not a member of this ticket’s project');
  }
}

function agentOwnsRun(req, run) {
  return Boolean(req.runtime) && String(run.runtime_id) === String(req.runtime.id);
}

async function assertCanReadRun(req, run) {
  if (req.agent) {
    requireRuntimeActor(req);
    // Node reads are project-scoped: requireRunGrant/requireTicketGrant has
    // already checked the runtime's active grant for this run's project, so a
    // reviewer may inspect another runtime's run in its granted project.
    return;
  }

  const role = req.user?.role;
  const userId = req.user?.userId || req.user?.id;
  if (
    !role ||
    !userId ||
    !OPERATOR_ROLES.has(role) ||
    !(await PermissionService.hasPermission(role, 'AGENT_READ'))
  ) {
    throw new ForbiddenError('Operator permission required');
  }
  if (role === 'super_admin') {
    return;
  }

  await assertProjectAccess(run, userId);
}

async function assertCanWriteRun(req, run) {
  if (req.agent) {
    if (!agentOwnsRun(req, run)) {
      throw new ForbiddenError('Harness run belongs to another runtime');
    }
    return;
  }
  return assertCanReadRun(req, run);
}

/**
 * @openapi
 * /harness/runs:
 *   post:
 *     tags: [Harness]
 *     summary: Start a durable harness run for an assigned agent ticket
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ticketId, branch]
 *             properties:
 *               ticketId: { $ref: '#/components/schemas/NumericId' }
 *               branch: { type: string }
 *               baseSha: { type: string, nullable: true }
 *               workspacePath: { type: string, nullable: true }
 *               sessionId: { type: string, nullable: true }
 *               provider: { type: string, nullable: true }
 *               model: { type: string, nullable: true }
 *               providerBaseUrl: { type: string, nullable: true }
 *               providerRegion: { type: string, nullable: true }
 *               attempt: { type: integer, minimum: 1 }
 *               repoProfileId: { type: string, pattern: '^[0-9a-fA-F-]{36}$', nullable: true }
 *               repoProfileVersion: { type: integer, minimum: 1, nullable: true }
 *               purpose: { type: string, enum: [build, fix], default: build }
 *               fixRequestId: { type: string, pattern: '^[0-9a-fA-F-]{36}$', nullable: true }
 *     responses:
 *       201:
 *         description: Harness run created
 *       409:
 *         description: Incomplete dependencies, an active run, or published work already exists
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post('/runs', verifyTokenOrAgent, requireRuntime('running'), forBodyTicket(), requireBodyGrant('worker'), async (req, res, next) => {
  try {
    const actor = actorOf(req);
    const {
      ticketId,
      branch,
      baseSha,
      workspacePath,
      sessionId,
      provider,
      model,
      providerBaseUrl,
      providerRegion,
      attempt,
      repoProfileId,
      repoProfileVersion,
      purpose,
      fixRequestId,
    } = req.body || {};

    const run = await HarnessRunService.startRun({
      ticketId,
      ...actor,
      branch,
      baseSha,
      workspacePath,
      sessionId,
      provider,
      model,
      providerBaseUrl,
      providerRegion,
      attempt,
      repoProfileId,
      repoProfileVersion,
      purpose,
      fixRequestId,
    });

    // The supervisor needs the budget/routing policy before it creates the
    // session. Prefer the policy resolved inside the start transaction; only
    // fall back to a second read for legacy callers/rows.
    let budgetPolicy = run.budget_policy || null;
    let privacyPolicy = run.privacy_policy || null;
    const {
      budget_policy: _startPolicy,
      privacy_policy: _startPrivacyPolicy,
      ...runData
    } = run;
    if (!budgetPolicy) {
      try {
        budgetPolicy = await HarnessBudgetService.getPolicy(run.project_id, {
          ticketId: run.ticket_id,
          extraModels: run.model ? [run.model] : [],
        });
      } catch (policyError) {
        logger.warn(`Could not load harness budget policy for run ${run.id}: ${policyError.message}`);
      }
    }
    const reserved = Number(run.budget_reserved_usd) || 0;
    if (budgetPolicy) {
      budgetPolicy = { ...budgetPolicy, reservedCostUsd: reserved };
    } else {
      // Fail closed enough to finish locally: keep the reservation cap and a
      // free-only routing hint rather than silently using unconstrained defaults.
      budgetPolicy = {
        source: 'reservation_only',
        reservedCostUsd: reserved,
        routing: { policy: 'free_only' },
        ...(reserved > 0 ? { limits: { maxCostUsd: reserved } } : {}),
      };
    }

    res.status(201).json({
      success: true,
      data: runData,
      budgetPolicy,
      privacyPolicy,
    });
  } catch (error) {
    logger.error('POST /harness/runs failed:', error);
    next(error);
  }
});

router.get('/runs/:runId', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker', 'reviewer', 'planner'), async (req, res, next) => {
  try {
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertCanReadRun(req, run);
    res.json({ success: true, data: run });
  } catch (error) {
    logger.error('GET /harness/runs/:runId failed:', error);
    next(error);
  }
});

router.get('/agents/:runtimeId/runs', verifyTokenOrAgent, requireRuntime('running'), requireRole('worker', 'reviewer', 'planner'), selfAgentOnly('runtimeId'), async (req, res, next) => {
  try {
    const actor = actorOf(req);
    if (String(actorIdOf(req)) !== String(req.params.runtimeId)) {
      throw new ForbiddenError('Cannot list runs for another runtime');
    }

    const runs = await HarnessRunService.listActiveRunsForActor(actor);
    res.json({ success: true, data: runs });
  } catch (error) {
    logger.error('GET /harness/agents/:runtimeId/runs failed:', error);
    next(error);
  }
});

router.get('/agents/:runtimeId/workspaces', verifyTokenOrAgent, requireRuntime('running'), requireRole('worker', 'reviewer', 'planner'), selfAgentOnly('runtimeId'), async (req, res, next) => {
  try {
    const actor = actorOf(req);
    if (String(actorIdOf(req)) !== String(req.params.runtimeId)) {
      throw new ForbiddenError('Cannot list workspaces for another runtime');
    }

    const paths = await HarnessRunService.listActiveWorkspacePathsForActor(actor);
    res.json({ success: true, data: paths });
  } catch (error) {
    logger.error('GET /harness/agents/:runtimeId/workspaces failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/publish', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker'), async (req, res, next) => {
  try {
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertCanWriteRun(req, run);

    const updated = await HarnessRunService.recordPublish(
      req.params.runId,
      runActorArg(req),
      { headSha: req.body?.headSha, prUrl: req.body?.prUrl }
    );

    try {
      await HarnessAuditService.recordPublish({
        runId: updated.id,
        projectId: updated.project_id,
        ticketId: updated.ticket_id,
        runtimeId: updated.runtime_id,
        headSha: updated.head_sha,
        prUrl: updated.pr_url,
        actorType: 'runtime',
        actorId: actorIdOf(req),
      });
    } catch (auditError) {
      // Publishing evidence is already durable; an audit write failure is
      // logged but must not make the agent retry a successful push/PR.
      logger.warn(`Harness publish audit failed for run ${updated.id}: ${auditError.message}`);
    }

    res.json({ success: true, data: updated });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/publish failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/reconcile', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker'), async (req, res, next) => {
  try {
    actorOf(req);
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertCanWriteRun(req, run);

    const reconciled = await HarnessRunService.reconcileRun(req.params.runId);
    if (!reconciled) {
      throw new ConflictError('Harness run is not terminal');
    }

    res.json({ success: true, data: reconciled });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/reconcile failed:', error);
    next(error);
  }
});

async function assertOperatorCanAccess(req, run) {
  if (req.agent) {
    throw new ForbiddenError('Operator JWT required');
  }

  const role = req.user?.role;
  const userId = req.user?.userId || req.user?.id;
  if (
    !role ||
    !userId ||
    !OPERATOR_ROLES.has(role) ||
    !(await PermissionService.hasPermission(role, 'TICKET_UPDATE'))
  ) {
    throw new ForbiddenError('Operator ticket permission required');
  }
  if (role === 'super_admin') {
    return;
  }

  await assertProjectAccess(run, userId);
}

/**
 * @openapi
 * /harness/runs/{runId}/force-clean-restart:
 *   post:
 *     tags: [Harness]
 *     summary: Force-clean-restart a stuck operator-visible harness run (fg-33 FR10)
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: runId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason, confirm, idempotencyKey]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               confirm: { type: boolean, enum: [true] }
 *               idempotencyKey: { type: string, minLength: 8, maxLength: 128 }
 *     responses:
 *       200:
 *         description: Run restarted, stale leases cleared, audit written (or idempotent replay)
 *       400:
 *         description: Validation error
 *       403:
 *         description: Operator permission or project membership required
 *       404:
 *         description: Harness run not found
 *       409:
 *         description: Run is already terminal with no active lease or succeeded
 */
router.post('/runs/:runId/force-clean-restart', verifyToken, validate({ body: forceCleanRestartSchema }), async (req, res, next) => {
  try {
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertOperatorCanAccess(req, run);
    const actorId = req.user?.userId ?? req.user?.id ?? null;
    const result = await HarnessRunService.forceCleanRestart(req.params.runId, {
      reason: req.body.reason,
      confirm: req.body.confirm,
      idempotencyKey: req.body.idempotencyKey,
      actor: { type: 'user', id: actorId },
    });
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/force-clean-restart failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/dead-letter', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker'), async (req, res, next) => {
  try {
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertOperatorCanAccess(req, run);

    const dead = run.purpose === 'task'
      ? await HarnessRunService.deadLetterTaskRun(req.params.runId, {
        error: req.body?.error,
      })
      : await HarnessRunService.deadLetterRun(req.params.runId, {
        error: req.body?.error,
      });
    res.json({ success: true, data: dead });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/dead-letter failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/adopt', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker'), async (req, res, next) => {
  try {
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertOperatorCanAccess(req, run);

    const adopted = await HarnessRunService.adoptPublishedRun(req.params.runId, {
      prUrl: req.body?.prUrl,
    });
    res.json({ success: true, data: adopted });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/adopt failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/release-ticket', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker'), async (req, res, next) => {
  try {
    let released;
    if (req.agent) {
      // Agents may only release failed runs; dead_letter is a manual hold.
      released = await HarnessRunService.releaseTicketForRun(
        req.params.runId,
        { runtimeId: requireRuntimeActor(req) }
      );
    } else {
      const run = await HarnessRunService.getRun(req.params.runId);
      await assertOperatorCanAccess(req, run);
      released = await HarnessRunService.releaseTicketForRun(
        req.params.runId,
        { allowDeadLetter: true }
      );
    }

    res.json({ success: true, data: { released: Boolean(released) } });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/release-ticket failed:', error);
    next(error);
  }
});

router.get('/runs/:runId/checkpoints', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker', 'reviewer', 'planner'), async (req, res, next) => {
  try {
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertCanReadRun(req, run);
    const checkpoints = await HarnessRunService.getCheckpoints(req.params.runId);
    res.json({ success: true, data: checkpoints });
  } catch (error) {
    logger.error('GET /harness/runs/:runId/checkpoints failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/checkpoints', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker', 'reviewer', 'planner'), async (req, res, next) => {
  try {
    actorOf(req);
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertCanWriteRun(req, run);
    if (run.purpose !== 'task' && req.runtime && req.runtime.role !== 'worker') {
      throw new ForbiddenError('Runtime role cannot write this run');
    }

    const checkpoint = await HarnessRunService.recordCheckpoint(
      req.params.runId,
      req.body?.step,
      req.body?.payload
    );

    res.status(201).json({ success: true, data: checkpoint });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/checkpoints failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/heartbeat', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker', 'reviewer', 'planner'), async (req, res, next) => {
  try {
    if (req.runtime && req.runtime.role !== 'worker') {
      const current = await HarnessRunService.getRun(req.params.runId);
      if (current.purpose !== 'task') {
        throw new ForbiddenError('Runtime role cannot heartbeat this run');
      }
    }
    const run = await HarnessRunService.heartbeat(
      req.params.runId,
      runActorArg(req),
      req.body?.step
    );
    res.json({ success: true, data: run });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/heartbeat failed:', error);
    next(error);
  }
});

router.post('/runs/:runId/finish', verifyTokenOrAgent, requireRuntime('running'), forRunParam(), requireRunGrant('worker', 'reviewer', 'planner'), async (req, res, next) => {
  try {
    actorOf(req);
    const run = await HarnessRunService.getRun(req.params.runId);
    await assertCanWriteRun(req, run);
    if (run.purpose === 'task') {
      if (req.body?.headSha || req.body?.prUrl) {
        throw new ConflictError('Task runs cannot publish headSha/prUrl');
      }
      const finishedTask = await HarnessRunService.finishTaskRun(req.params.runId, {
        status: req.body?.status,
        error: req.body?.error,
      });
      try {
        await HarnessEventService.ensureTerminalEvent({
          runId: finishedTask.id,
          status: finishedTask.status,
          error: finishedTask.error,
          headSha: null,
          prUrl: null,
        });
      } catch (eventError) {
        logger.warn(`Harness task terminal event failed for run ${finishedTask.id}: ${eventError.message}`);
      }
      try {
        await HarnessUsageService.flushRunToUsageLogs(finishedTask.id);
      } catch (usageError) {
        logger.warn(`Harness task usage flush failed for run ${finishedTask.id}: ${usageError.message}`);
      }
      return res.json({ success: true, data: finishedTask });
    }
    if (req.runtime && req.runtime.role !== 'worker') {
      throw new ForbiddenError('Runtime role cannot finish this run');
    }

    const finished = await HarnessRunService.finishRun(req.params.runId, {
      status: req.body?.status,
      error: req.body?.error,
      headSha: req.body?.headSha,
      prUrl: req.body?.prUrl,
    });

    try {
      if (finished.head_sha || finished.pr_url) {
        await HarnessAuditService.recordPublish({
          runId: finished.id,
          projectId: finished.project_id,
          ticketId: finished.ticket_id,
          runtimeId: finished.runtime_id,
          headSha: finished.head_sha,
          prUrl: finished.pr_url,
          actorType: 'runtime',
          actorId: actorIdOf(req),
          reason: `run finished as ${finished.status}`,
        });
      }
    } catch (auditError) {
      logger.warn(`Harness finish audit failed for run ${finished.id}: ${auditError.message}`);
    }

    let artifactsComplete = true;
    try {
      await HarnessEventService.ensureTerminalEvent({
        runId: finished.id,
        status: finished.status,
        error: finished.error,
        headSha: finished.head_sha,
        prUrl: finished.pr_url,
      });
    } catch (eventError) {
      artifactsComplete = false;
      logger.warn(`Harness terminal event failed for run ${finished.id}: ${eventError.message}`);
    }

    try {
      await HarnessUsageService.flushRunToUsageLogs(finished.id);
    } catch (usageError) {
      artifactsComplete = false;
      logger.warn(`Harness usage flush failed for run ${finished.id}: ${usageError.message}`);
    }

    if (artifactsComplete) {
      try {
        await HarnessRunService.markArtifactsFinalized(finished.id);
      } catch (markError) {
        logger.warn(`Harness run ${finished.id} could not be marked finalized: ${markError.message}`);
      }
    }

    res.json({ success: true, data: finished });
  } catch (error) {
    logger.error('POST /harness/runs/:runId/finish failed:', error);
    next(error);
  }
});

router.get('/tickets/:ticketId/run', verifyTokenOrAgent, requireRuntime('running'), forTicketParam(), requireTicketGrant('worker', 'reviewer', 'planner'), async (req, res, next) => {
  try {
    const run = await HarnessRunService.getLatestRunForTicket(req.params.ticketId);
    if (!run) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'No harness run for this ticket' },
      });
    }
    await assertCanReadRun(req, run);
    res.json({ success: true, data: run });
  } catch (error) {
    logger.error('GET /harness/tickets/:ticketId/run failed:', error);
    next(error);
  }
});

router.post('/leases', verifyTokenOrAgent, requireRuntime('running'), forBodyTicket(), requireBodyGrant('worker'), async (req, res, next) => {
  try {
    const lease = await HarnessRunService.claimLease({
      ticketId: req.body?.ticketId,
      runId: req.body?.runId,
      ...actorOf(req),
      ttlSeconds: req.body?.ttlSeconds,
    });

    if (!lease) {
      return res.status(409).json({
        success: false,
        error: { code: 'CONFLICT', message: 'Ticket is leased by another run' },
      });
    }

    res.status(201).json({ success: true, data: lease });
  } catch (error) {
    logger.error('POST /harness/leases failed:', error);
    next(error);
  }
});

router.post('/leases/:ticketId/renew', verifyTokenOrAgent, requireRuntime('running'), forTicketParam(), requireTicketGrant('worker'), async (req, res, next) => {
  try {
    const lease = await HarnessRunService.renewLease({
      ticketId: req.params.ticketId,
      runId: req.body?.runId,
      ...actorOf(req),
      ttlSeconds: req.body?.ttlSeconds,
    });

    if (!lease) {
      return res.status(409).json({
        success: false,
        error: { code: 'CONFLICT', message: 'Lease is not held by this run' },
      });
    }

    res.json({ success: true, data: lease });
  } catch (error) {
    logger.error('POST /harness/leases/:ticketId/renew failed:', error);
    next(error);
  }
});

router.delete('/leases/:ticketId', verifyTokenOrAgent, requireRuntime('running'), forTicketParam(), requireTicketGrant('worker'), async (req, res, next) => {
  try {
    actorOf(req);
    const runId = req.body?.runId || req.query.runId;
    const run = await HarnessRunService.getRun(runId);
    await assertCanWriteRun(req, run);

    const released = await HarnessRunService.releaseLease(req.params.ticketId, runId);
    if (!released) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Lease not found' },
      });
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('DELETE /harness/leases/:ticketId failed:', error);
    next(error);
  }
});

module.exports = router;
