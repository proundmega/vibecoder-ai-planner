const express = require('express');
const router = express.Router();
const { verifyToken, verifyTokenOrAgent, rateLimiter } = require('../middleware/auth');
const { forBodyProject, forbidPoolLease } = require('../middleware/agentProjectScope');
const {
  requireRuntime, requireRole, requireBodyGrant, requireQaGrant,
} = require('../middleware/agentRole');
const { requireAnyPermission } = require('../middleware/permissions');
const {
  requireHumanProjectMembership,
} = require('../middleware/humanActor');
const { validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const QaVerificationService = require('../services/QaVerificationService');
const { ForbiddenError } = require('../errors/HttpError');

function requireAgentRuntime(req) {
  if (!req.agent || !req.runtime || !req.runtime.id) {
    throw new ForbiddenError('Agent runtime required');
  }
  return req.runtime.id;
}

/**
 * @openapi
 * /tickets/{ticketId}/qa:
 *   get:
 *     tags: [Tickets]
 *     summary: Read the latest behavioral QA verification for a ticket
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Latest QA verification and evidence, or null
 *       403:
 *         description: Not a member of the ticket project
 *       404:
 *         description: Ticket not found
 */
router.get(
  '/tickets/:ticketId/qa',
  verifyToken,
  requireAnyPermission('TICKET_READ'),
  validatePathParams({ ticketId: pathParams.ticketId }),
  requireHumanProjectMembership,
  async (req, res, next) => {
    try {
      const data = await QaVerificationService.getLatestForTicket(req.params.ticketId);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/qa/rerun:
 *   post:
 *     tags: [Tickets]
 *     summary: Re-queue behavioral QA for the ticket's current PR head
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: QA verification queued
 *       403:
 *         description: Ticket update permission or project membership required
 *       409:
 *         description: No linked PR or QA is not enabled for the active profile
 */
router.post(
  '/tickets/:ticketId/qa/rerun',
  verifyToken,
  rateLimiter(10, 60 * 1000, {
    standardErrorEnvelope: true,
    skipIpWhitelist: true,
    keyGenerator: (req) => {
      const userId = req.user?.userId ?? req.user?.id;
      return userId == null ? null : `qa-rerun:${userId}`;
    },
  }),
  requireAnyPermission('TICKET_UPDATE'),
  validatePathParams({ ticketId: pathParams.ticketId }),
  requireHumanProjectMembership,
  async (req, res, next) => {
    try {
      const data = await QaVerificationService.rerun(req.params.ticketId, req.user);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @openapi
 * /harness/qa/claim:
 *   post:
 *     tags: [Harness]
 *     summary: Claim the oldest queued or lease-expired QA verification
 *     security:
 *       - ApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [projectId]
 *             properties:
 *               projectId: { $ref: '#/components/schemas/NumericId' }
 *               leaseSeconds: { type: integer, minimum: 30, maximum: 86400 }
 *     responses:
 *       200:
 *         description: Claimed QA verification or null
 *       204:
 *         description: No QA verification to claim
 *       403:
 *         description: Running reviewer runtime with project grant required
 */
router.post(
  '/harness/qa/claim',
  verifyTokenOrAgent,
  forbidPoolLease,
  requireRuntime('running'),
  requireRole('reviewer'),
  forBodyProject('projectId'),
  requireBodyGrant('reviewer'),
  async (req, res, next) => {
    try {
      const runtimeId = requireAgentRuntime(req);
      const job = await QaVerificationService.claimNext(
        req.body?.projectId,
        runtimeId,
        req.body?.leaseSeconds ?? req.body?.lease_seconds
      );
      if (!job) return res.status(204).end();
      return res.json({ success: true, data: job });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /harness/qa/{qaId}/heartbeat:
 *   post:
 *     tags: [Harness]
 *     summary: Extend a claimed QA verification lease
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: qaId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Updated lease expiry
 *       409:
 *         description: Lease is no longer active
 */
router.post(
  '/harness/qa/:qaId/heartbeat',
  verifyTokenOrAgent,
  forbidPoolLease,
  requireRuntime('running'),
  requireRole('reviewer'),
  requireQaGrant('reviewer'),
  validatePathParams({ qaId: pathParams.qaId }),
  async (req, res, next) => {
    try {
      const data = await QaVerificationService.heartbeat(
        req.params.qaId,
        requireAgentRuntime(req),
        req.body?.leaseSeconds ?? req.body?.lease_seconds
      );
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @openapi
 * /harness/qa/{qaId}/complete:
 *   post:
 *     tags: [Harness]
 *     summary: Complete a claimed QA verification with a bounded report
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: qaId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [verdict, summary]
 *             properties:
 *               verdict: { type: string, enum: [pass, fail, partial, error] }
 *               summary: { type: string, maxLength: 4000 }
 *               evidence: { type: object }
 *     responses:
 *       200:
 *         description: Completed QA verification
 *       409:
 *         description: Lease expired, stale SHA or cancelled job
 */
router.post(
  '/harness/qa/:qaId/complete',
  verifyTokenOrAgent,
  forbidPoolLease,
  requireRuntime('running'),
  requireRole('reviewer'),
  requireQaGrant('reviewer'),
  validatePathParams({ qaId: pathParams.qaId }),
  async (req, res, next) => {
    try {
      const data = await QaVerificationService.complete(
        req.params.qaId,
        requireAgentRuntime(req),
        req.body || {}
      );
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @openapi
 * /harness/qa/{qaId}/fail:
 *   post:
 *     tags: [Harness]
 *     summary: Mark a claimed QA verification failed with a bounded reason
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: qaId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               errorCode: { type: string }
 *               summary: { type: string }
 *     responses:
 *       200:
 *         description: Failed QA verification
 *       409:
 *         description: Lease expired or stale job
 */
router.post(
  '/harness/qa/:qaId/fail',
  verifyTokenOrAgent,
  forbidPoolLease,
  requireRuntime('running'),
  requireRole('reviewer'),
  requireQaGrant('reviewer'),
  validatePathParams({ qaId: pathParams.qaId }),
  async (req, res, next) => {
    try {
      const data = await QaVerificationService.fail(
        req.params.qaId,
        requireAgentRuntime(req),
        req.body || {}
      );
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
