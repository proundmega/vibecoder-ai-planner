const express = require('express');
const router = express.Router();
const { verifyTokenOrAgent } = require('../middleware/auth');
const { forTicketParam, forQueryProject, forbidPoolLease } = require('../middleware/agentProjectScope');
const {
  requireRuntime,
  requireTicketGrant,
  requireQueryProjectGrant,
} = require('../middleware/agentRole');
const FixQueueService = require('../services/FixQueueService');
const FixCompletionService = require('../services/FixCompletionService');

function requireRuntimeIdentity(req, res, next) {
  if (!req.runtime || !req.runtime.id) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'RUNTIME_REQUIRED',
        message: 'A running agent runtime is required for this fix endpoint',
      },
    });
  }
  return next();
}

// fg-32b1: due fix requests for one project.
router.get(
  '/agents/fix-queue',
  verifyTokenOrAgent,
  forbidPoolLease,
  requireRuntime('running'),
  forQueryProject(),
  requireQueryProjectGrant('worker'),
  requireRuntimeIdentity,
  async (req, res, next) => {
    try {
      const requests = await FixQueueService.listQueue(req.query.projectId, {
        limit: req.query.limit,
      });
      res.json({ success: true, data: requests });
    } catch (error) {
      next(error);
    }
  }
);

// fg-32b1: atomic claim with a lease. A repeat claim by the same live owner is
// idempotent; another owner's live lease conflicts.
router.post(
  '/tickets/:ticketId/fix/claim',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker'),
  requireRuntimeIdentity,
  async (req, res, next) => {
    try {
      const result = await FixQueueService.claim(req.params.ticketId, {
        runtimeId: req.runtime.id,
        leaseSeconds: req.body?.lease_seconds ?? req.body?.leaseSeconds,
      });
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
);

// fg-32b1: lease heartbeat for the owning runtime.
router.post(
  '/tickets/:ticketId/fix/renew',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker'),
  requireRuntimeIdentity,
  async (req, res, next) => {
    try {
      const request = await FixQueueService.renew(req.params.ticketId, {
        runtimeId: req.runtime.id,
        leaseSeconds: req.body?.lease_seconds ?? req.body?.leaseSeconds,
      });
      res.json({ success: true, data: { request } });
    } catch (error) {
      next(error);
    }
  }
);

// fg-32d2a: the fixer published, hand the ticket back to review.
router.post(
  '/tickets/:ticketId/fix/complete',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker'),
  requireRuntimeIdentity,
  async (req, res, next) => {
    try {
      const result = await FixCompletionService.complete(req.params.ticketId, {
        runtimeId: req.runtime.id,
        headSha: req.body?.head_sha ?? req.body?.headSha,
        requestId: req.body?.request_id ?? req.body?.requestId,
        summary: req.body?.summary,
      });
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/fix/fail:
 *   post:
 *     tags: [Tickets]
 *     summary: Record a failed fix attempt
 *     description: >
 *       Requeues with backoff, or escalates at the attempt limit. FR10
 *       no-progress failures (a moved remote, an empty publish or an identical
 *       verification failure twice) escalate immediately and set `noProgress`.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               request_id: { type: string, format: uuid }
 *               error: { type: string }
 *               attempt: { type: integer, minimum: 1, description: 'The attempt the caller started; a stale retry is idempotent and a future attempt is rejected' }
 *     responses:
 *       200:
 *         description: Failure recorded, or an idempotent stale-attempt response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     attempts: { type: integer }
 *                     requeued: { type: boolean }
 *                     escalated: { type: boolean }
 *                     failed: { type: boolean }
 *                     alreadyRecorded: { type: boolean }
 *                     backoffSeconds: { type: integer }
 *                     reason: { type: string }
 *                     noProgress: { type: string }
 *                     request: { type: object }
 *       400:
 *         description: Validation error
 *       409:
 *         description: The request is not failable or the lease expired
 */
// fg-32d2b: a failed fix attempt is requeued with backoff or escalated.
router.post(
  '/tickets/:ticketId/fix/fail',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker'),
  requireRuntimeIdentity,
  async (req, res, next) => {
    try {
      const result = await FixQueueService.fail(req.params.ticketId, {
        runtimeId: req.runtime.id,
        requestId: req.body?.request_id ?? req.body?.requestId,
        error: req.body?.error,
        attempt: req.body?.attempt,
      });
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
