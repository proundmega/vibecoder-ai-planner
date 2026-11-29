const express = require('express');
const router = express.Router();
const { verifyToken, verifyTokenOrAgent } = require('../middleware/auth');
const { forTicketParam } = require('../middleware/agentProjectScope');
const { requireRuntime, requireTicketGrant } = require('../middleware/agentRole');
const {
  requireHumanStatusPermission,
  requireHumanProjectMembership,
} = require('../middleware/humanActor');
const { validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const ReviewService = require('../services/ReviewService');
const FixDispatchService = require('../services/FixDispatchService');
const FixRequestService = require('../services/FixRequestService');
const FixEscalationService = require('../services/FixEscalationService');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Agents are authorized by runtime role/grant; humans need the same permission
 * as a normal status change. Kept local so one route can serve both callers.
 */
function requireAgentRuntime(req, res, next) {
  if (!req.agent) return next();
  if (!req.runtime || !req.runtime.id) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'RUNTIME_REQUIRED',
        message: 'A running reviewer runtime is required',
      },
    });
  }
  return next();
}

/**
 * @openapi
 * /tickets/{ticketId}/review/request-changes:
 *   post:
 *     tags: [Tickets]
 *     summary: Request a fix for a completed request_changes review
 *     description: >
 *       Idempotent per `attempt_id`. Returns the request, or an escalation
 *       when the round cap or the FR10 no-progress rule stops the loop.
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
 *               attempt_id: { type: string, format: uuid }
 *               feedback: { type: string }
 *     responses:
 *       200:
 *         description: Existing request or an escalation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     id: { type: string }
 *                     state: { type: string }
 *                     escalated: { type: boolean }
 *                     reason: { type: string }
 *                     round: { type: integer }
 *                     detail: { type: string }
 *                     idempotent: { type: boolean }
 *       201:
 *         description: Fix request created
 *       400:
 *         description: Validation error
 *       409:
 *         description: The ticket or review cannot be dispatched
 */
// fg-32a: the reviewer calls this after writing a completed request_changes
// attempt. The endpoint is idempotent per attempt id.
router.post(
  '/:ticketId/review/request-changes',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  validatePathParams({ ticketId: pathParams.ticketId }),
  requireTicketGrant('reviewer'),
  requireAgentRuntime,
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  async (req, res, next) => {
    try {
      const attemptId = req.body?.attempt_id ?? req.body?.attemptId ?? null;
      if (req.agent && !attemptId) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'attempt_id is required for reviewer agents',
          },
        });
      }
      // fg-32c2b: the project/deployment fix-loop mode decides who may
      // dispatch a fix. Reviewer agents need `auto`; humans need manual/auto.
      const source = req.agent ? 'reviewer' : 'human';
      await FixDispatchService.assertCanCreate(req.params.ticketId, source);
      const feedback = req.body?.feedback ?? null;

      const result = await FixRequestService.createOrEnsure(
        req.params.ticketId,
        {
          attemptId,
          feedback,
        },
        {
          actorId: req.runtime?.id ?? req.agent?.id
            ?? req.user?.userId ?? req.user?.id ?? null,
          // Keep the human's reason on the phase-history row.
          phaseMetadata: feedback ? { feedback } : null,
        }
      );
      if (result.escalated) {
        // FR9: the round cap escalates instead of creating another request.
        return res.status(200).json({
          success: true,
          data: {
            escalated: true,
            reason: result.reason,
            round: result.round,
            ...(result.detail ? { detail: result.detail } : {}),
            idempotent: result.idempotent === true,
          },
        });
      }
      res.status(result.created ? 201 : 200).json({
        success: true,
        data: result.request,
      });
    } catch (err) { next(err); }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/fix/escalate:
 *   post:
 *     tags: [Tickets]
 *     summary: Escalate a stuck fix to a human
 *     description: >
 *       Phase-aware escalation (fg-32d1, FR9). Reviewer agents and human
 *       members may call it. It marks the ticket and its active fix request
 *       escalated; a ticket already in `human_approval` is an idempotent no-op.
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
 *               reason: { type: string, maxLength: 500 }
 *               requestId: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Escalated, or an idempotent no-op
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket or fix request not found
 *       409:
 *         description: The current phase cannot be escalated
 */
// fg-32d1: reviewer or human escalation (round cap, repeated findings, a
// moved branch or a stuck fix). Phase-aware; a no-op in human_approval.
router.post(
  '/:ticketId/fix/escalate',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  validatePathParams({ ticketId: pathParams.ticketId }),
  requireTicketGrant('reviewer'),
  requireAgentRuntime,
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  async (req, res, next) => {
    try {
      const requestId = req.body?.request_id ?? req.body?.requestId ?? null;
      if (requestId != null && !UUID_RE.test(String(requestId))) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'requestId must be a UUID',
          },
        });
      }
      const reason = typeof req.body?.reason === 'string'
        && req.body.reason.trim() !== ''
        ? req.body.reason.trim().slice(0, 500)
        : 'manual_escalation';
      const result = await FixEscalationService.escalate(req.params.ticketId, {
        reason,
        requestId,
        actorType: req.agent ? 'agent' : 'human',
        actorId: req.runtime?.id ?? req.agent?.id
          ?? req.user?.userId ?? req.user?.id ?? null,
      });
      res.json({ success: true, data: result });
    } catch (err) { next(err); }
  }
);

// The worker publishes the diff it produced; reviewers read PR diffs through
// GET /tickets/:ticketId/review/diff.
router.post('/:ticketId/review/local-diff', verifyTokenOrAgent, requireRuntime('running'), forTicketParam(), requireTicketGrant('worker'), async (req, res, next) => {
  try {
    const { files } = req.body;
    if (!Array.isArray(files)) {
      return res.status(400).json({ success: false, error: { message: 'files must be a non-empty array' } });
    }
    const MAX_FILES = 200;
    if (files.length > MAX_FILES) {
      return res.status(400).json({ success: false, error: { message: `Too many files (max ${MAX_FILES})` } });
    }
    const MAX_CONTENT_SIZE = 500 * 1024;
    for (const f of files) {
      if ((f.new_content && f.new_content.length > MAX_CONTENT_SIZE) ||
          (f.old_content && f.old_content.length > MAX_CONTENT_SIZE)) {
        return res.status(400).json({ success: false, error: { message: `File ${f.path} content exceeds max size` } });
      }
    }
    const result = await ReviewService.saveLocalDiff(req.params.ticketId, files);
    res.status(201).json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.get('/:ticketId/review/local-diff', verifyToken, async (req, res, next) => {
  try {
    const diffs = await ReviewService.getLocalDiff(req.params.ticketId);
    res.json({ success: true, data: { files: diffs } });
  } catch (err) { next(err); }
});

module.exports = router;
