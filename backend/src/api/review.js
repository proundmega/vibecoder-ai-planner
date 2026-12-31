const express = require('express');
const router = express.Router();
const { verifyToken, verifyTokenOrAgent } = require('../middleware/auth');
const { forTicketParam } = require('../middleware/agentProjectScope');
const { requireRuntime, requireTicketGrant } = require('../middleware/agentRole');
const {
  requireHumanStatusPermission,
  requireHumanProjectMembership,
} = require('../middleware/humanActor');
const { validate, validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const {
  attemptStartSchema,
  attemptCompleteSchema,
  attemptFailSchema,
  secondReviewDecisionSchema,
  secondReviewProviderConfigSchema,
  passEventSchema,
} = require('../validators/reviewAttempt');
const { pool, transaction } = require('../db');
const { NotFoundError, ConflictError } = require('../errors/HttpError');
const ReviewService = require('../services/ReviewService');
const ReviewAttemptStore = require('../services/ReviewAttemptStore');
const ReviewFindingStore = require('../services/ReviewFindingStore');
const SecondReviewService = require('../services/SecondReviewService');
const phaseService = require('../services/PhaseService');
const FixDispatchService = require('../services/FixDispatchService');
const FixRequestService = require('../services/FixRequestService');
const FixEscalationService = require('../services/FixEscalationService');
const AutonomyGateService = require('../services/AutonomyGateService');
const ReviewerIdentityService = require('../services/ReviewerIdentityService');
const QaVerificationService = require('../services/QaVerificationService');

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
 *               details:
 *                 type: object
 *                 description: Optional bounded evidence sets (for example both review passes) recorded in phase history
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
      // fg-162 D9: optional escalation evidence (both passes' findings and the
      // explicit reasons). Keep the payload bounded and never accept arrays or
      // secrets at the top level.
      let details = null;
      if (req.body?.details != null) {
        if (typeof req.body.details !== 'object' || Array.isArray(req.body.details)) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'details must be a JSON object',
            },
          });
        }
        const encoded = JSON.stringify(req.body.details);
        if (encoded.length > 32768) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'details exceeds 32768 bytes',
            },
          });
        }
        details = req.body.details;
      }
      const result = await FixEscalationService.escalate(req.params.ticketId, {
        reason,
        requestId,
        actorType: req.agent ? 'agent' : 'human',
        actorId: req.runtime?.id ?? req.agent?.id
          ?? req.user?.userId ?? req.user?.id ?? null,
        ...(details != null ? { details } : {}),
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

/**
 * @openapi
 * /tickets/{ticketId}/review/attempts:
 *   post:
 *     tags: [Tickets]
 *     summary: Start or reuse a harness review attempt
 *     description: >
 *       Returns the completed attempt when the reviewed SHA was already
 *       reviewed. Otherwise it reuses the open `started` attempt for the same
 *       ticket/SHA/pass (so a retry keeps the GitHub marker) or starts one.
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
 *             required: [reviewedSha]
 *             properties:
 *               reviewedSha: { type: string }
 *               round: { type: integer }
 *               provider: { type: string }
 *               model: { type: string }
 *               reviewPass: { type: string, enum: [primary, second] }
 *               parentAttemptId: { type: string, format: uuid }
 *               triggerReason: { type: string }
 *               promptVersion: { type: string }
 *     responses:
 *       200:
 *         description: Existing or new attempt
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket not found
 */
router.post(
  '/:ticketId/review/attempts',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: attemptStartSchema }),
  async (req, res, next) => {
    try {
      const ticket = await pool.query(
        'SELECT id FROM tickets WHERE id = $1 AND deleted_at IS NULL',
        [req.params.ticketId]
      );
      if (ticket.rows.length === 0) throw new NotFoundError('Ticket not found');

      // Resolve reviewer session/model from the authenticated runtime before
      // the advisory-locked attempt insert.
      const identity = await ReviewerIdentityService.resolve(req, req.body);
      const result = await ReviewAttemptStore.begin({
        ticketId: req.params.ticketId,
        reviewedSha: req.body.reviewedSha,
        round: req.body.round,
        provider: identity.provider,
        model: identity.model,
        reviewPass: req.body.reviewPass || 'primary',
        parentAttemptId: req.body.parentAttemptId,
        triggerReason: req.body.triggerReason,
        promptVersion: req.body.promptVersion,
        reviewerRuntimeId: identity.reviewerRuntimeId,
        reviewerSessionId: identity.reviewerSessionId,
        reviewerKind: identity.reviewerKind,
      });
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/attempts/{attemptId}/complete:
 *   post:
 *     tags: [Tickets]
 *     summary: Complete a harness review attempt
 *     description: >
 *       Stores the verdict, supervisor verification, usage and structured
 *       findings. Completing an already-completed attempt is idempotent and
 *       does not rewrite its findings.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: attemptId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [verdict]
 *             properties:
 *               verdict: { type: string, enum: [approve, request_changes, comment] }
 *               verification: { type: object, nullable: true }
 *               findings:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     findingKey: { type: string }
 *                     severity: { type: string, enum: [critical, warning, info] }
 *                     file: { type: string, nullable: true }
 *                     line: { type: integer, nullable: true }
 *                     message: { type: string }
 *                     suggestion: { type: string, nullable: true }
 *               githubReviewId: { type: integer, nullable: true }
 *               tokensIn: { type: integer, nullable: true }
 *               tokensOut: { type: integer, nullable: true }
 *               durationMs: { type: integer, nullable: true }
 *     responses:
 *       200:
 *         description: Completed attempt and findings
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket or attempt not found
 *       409:
 *         description: The attempt can no longer be completed
 */
router.post(
  '/:ticketId/review/attempts/:attemptId/complete',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({
    ticketId: pathParams.ticketId,
    attemptId: pathParams.attemptId,
  }),
  validate({ body: attemptCompleteSchema }),
  async (req, res, next) => {
    try {
      // Findings and completion commit together: a concurrent completion can
      // no longer overwrite the winner's findings before the idempotent return.
      const outcome = await transaction(async (client) => {
        // Advisory -> row lock order. `begin` takes the same advisory lock, so
        // an in-flight completion cannot let a concurrent begin insert a second
        // started attempt after the completed row is visible.
        const current = await ReviewAttemptStore.findById(
          req.params.attemptId, client);
        if (!current || String(current.ticket_id) !== String(req.params.ticketId)) {
          throw new NotFoundError('Review attempt not found for this ticket');
        }
        if (current.status === 'completed') {
          return { attempt: current, idempotent: true };
        }
        await ReviewAttemptStore.lockAttempt(
          current.ticket_id, current.reviewed_sha, current.review_pass, client);
        const locked = await ReviewAttemptStore.findById(
          req.params.attemptId, client, { forUpdate: true });
        if (!locked || String(locked.ticket_id) !== String(req.params.ticketId)) {
          throw new NotFoundError('Review attempt not found for this ticket');
        }
        if (locked.status === 'completed') {
          return { attempt: locked, idempotent: true };
        }
        if (req.body.findings !== undefined) {
          await ReviewFindingStore.replaceForAttempt(
            locked.id, req.body.findings, client);
        }
        const completed = await ReviewAttemptStore.complete(locked.id, {
          verdict: req.body.verdict,
          verification: req.body.verification,
          githubReviewId: req.body.githubReviewId,
          tokensIn: req.body.tokensIn,
          tokensOut: req.body.tokensOut,
          durationMs: req.body.durationMs,
        }, client);
        if (!completed) {
          throw new ConflictError('Review attempt can no longer be completed');
        }
        return { attempt: completed, idempotent: false };
      });
      return res.json({
        success: true,
        data: {
          ...outcome,
          findings: await ReviewFindingStore.listForAttempt(outcome.attempt.id),
        },
      });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/attempts/{attemptId}/fail:
 *   post:
 *     tags: [Tickets]
 *     summary: Mark a harness review attempt failed
 *     description: >
 *       A failed attempt is retryable; only a completed attempt blocks the
 *       same ticket/SHA/pass.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: attemptId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string }
 *     responses:
 *       200:
 *         description: Failed attempt
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket or attempt not found
 *       409:
 *         description: A completed attempt cannot be failed
 */
router.post(
  '/:ticketId/review/attempts/:attemptId/fail',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({
    ticketId: pathParams.ticketId,
    attemptId: pathParams.attemptId,
  }),
  validate({ body: attemptFailSchema }),
  async (req, res, next) => {
    try {
      const attempt = await attemptForTicket(
        req.params.ticketId,
        req.params.attemptId
      );
      if (attempt.status === 'completed') {
        throw new ConflictError('A completed review attempt cannot be failed');
      }
      const failed = await ReviewAttemptStore.fail(attempt.id, req.body.reason);
      if (!failed) {
        throw new ConflictError('Review attempt can no longer be failed');
      }
      return res.json({ success: true, data: { attempt: failed } });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/attempts/{attemptId}:
 *   get:
 *     tags: [Tickets]
 *     summary: Read a harness review attempt and its findings
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: attemptId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Attempt and findings
 *       404:
 *         description: Ticket or attempt not found
 */
router.get(
  '/:ticketId/review/attempts/:attemptId',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanProjectMembership,
  validatePathParams({
    ticketId: pathParams.ticketId,
    attemptId: pathParams.attemptId,
  }),
  async (req, res, next) => {
    try {
      const attempt = await attemptForTicket(
        req.params.ticketId,
        req.params.attemptId
      );
      const findings = await ReviewFindingStore.listForAttempt(attempt.id);
      return res.json({ success: true, data: { attempt, findings } });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/second-pass:
 *   post:
 *     tags: [Tickets]
 *     summary: Decide whether a second review pass may run
 *     description: >
 *       Evaluates the fg-47 trigger policy against the completed primary
 *       attempt's findings and the changed files, records the decision, and
 *       returns the configured pass identity and caps. The agent never
 *       re-implements the policy. When `decision.run` is false the response is
 *       an explicit skip (`decision.status: "skipped"`, `skipped: true`,
 *       `pass: null`, `second: null`, `previousFindings: []`) so a consumer
 *       cannot mistake an unexecuted pass or stale verdict for a run; callers
 *       must gate any pass use on `decision.run`.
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
 *             required: [parentAttemptId]
 *             properties:
 *               parentAttemptId: { type: string, format: uuid }
 *               files:
 *                 type: array
 *                 items: { type: string }
 *               disagreement: { type: boolean }
 *     responses:
 *       200:
 *         description: Second-pass decision
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket or attempt not found
 *       409:
 *         description: The attempt is not a completed primary attempt
 */
router.post(
  '/:ticketId/review/second-pass',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: secondReviewDecisionSchema }),
  async (req, res, next) => {
    try {
      const result = await SecondReviewService.decide(
        req.params.ticketId,
        req.body.parentAttemptId,
        {
          files: req.body.files,
          disagreement: req.body.disagreement,
        }
      );
      const run = result.run === true;
      return res.json({
        success: true,
        data: {
          ticketId: Number(req.params.ticketId),
          parentAttemptId: req.body.parentAttemptId,
          decision: {
            run,
            status: run ? 'selected' : 'skipped',
            finalized: result.finalized === true,
            reason: result.reason,
            mode: result.mode,
            trigger: result.trigger,
            highRisk: result.highRisk,
            primaryBlocking: result.primaryBlocking,
            costCapped: result.costCapped === true,
            capReason: result.capReason || null,
          },
          pass: run ? {
            provider: result.provider,
            model: result.model,
            promptVersion: result.promptVersion,
            independent: result.independent,
            fallback: result.fallback,
          } : null,
          caps: {
            maxTokens: result.maxTokens,
            maxDurationMinutes: result.maxDurationMinutes,
          },
          previousFindings: run ? (result.previousFindings || []) : [],
          primary: result.primary,
          second: run ? (result.second || null) : null,
          skipped: !run,
          eventId: result.eventId,
        },
      });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/second-pass/provider-config:
 *   post:
 *     tags: [Tickets]
 *     summary: Resolve the configured cross-provider second-pass credential
 *     description: >
 *       Resolves the backend-owned provider credential and verified reviewer
 *       model configured for the second review pass, scoped to the ticket's
 *       project and the authenticated reviewer runtime. The response is
 *       no-store and the credential is never persisted or echoed in pass
 *       events. Returns 404 SECOND_PROVIDER_UNAVAILABLE when the configured
 *       provider/model/credential is unavailable.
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
 *             required: [parentAttemptId]
 *             properties:
 *               parentAttemptId: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Decrypted provider config for the second pass (no-store)
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket, attempt or second-pass provider credential not found
 *       409:
 *         description: The pass is not configured as an independent second pass
 */
router.post(
  '/:ticketId/review/second-pass/provider-config',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: secondReviewProviderConfigSchema }),
  async (req, res, next) => {
    try {
      if (!req.agent) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'A reviewer agent runtime is required for second-pass provider config',
          },
        });
      }
      const data = await SecondReviewService.providerConfig(
        req.params.ticketId,
        req.body.parentAttemptId,
        { runtimeId: req.runtime?.id ?? null }
      );
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/passes/aggregate:
 *   get:
 *     tags: [Tickets]
 *     summary: Aggregate the primary and second review passes
 *     description: >
 *       Deduplicates findings by stable key, keeps the highest severity and
 *       both evidence sets, and returns the blocking/escalation decision. The
 *       per-pass finding rows remain authoritative.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: primaryAttemptId
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: secondAttemptId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Aggregated findings and decision
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket or attempt not found
 *       409:
 *         description: The attempts are not a completed primary/second pair
 */
router.get(
  '/:ticketId/review/passes/aggregate',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  async (req, res, next) => {
    try {
      const data = await SecondReviewService.aggregate(req.params.ticketId, {
        primaryAttemptId: req.query.primaryAttemptId,
        secondAttemptId: req.query.secondAttemptId,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/pass-events:
 *   post:
 *     tags: [Tickets]
 *     summary: Record a review pass lifecycle event
 *     description: >
 *       Stores started/completed/failed/skipped/escalated events emitted by the
 *       reviewer agent. The attempt rows remain the authoritative evidence;
 *       these rows are the pass timeline.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       201:
 *         description: Event recorded
 *       400:
 *         description: Validation error
 *       404:
 *         description: Ticket or attempt not found
 */
router.post(
  '/:ticketId/review/pass-events',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: passEventSchema }),
  async (req, res, next) => {
    try {
      const data = await SecondReviewService.recordEvent(
        req.params.ticketId,
        req.body
      );
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/pass-events:
 *   get:
 *     tags: [Tickets]
 *     summary: List review pass events
 *     description: Returns the newest pass decisions and lifecycle events for a ticket, optionally scoped to a SHA.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: sha
 *         schema: { type: string }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200 }
 *     responses:
 *       200:
 *         description: Pass events
 *       400:
 *         description: Validation error
 */
router.get(
  '/:ticketId/review/pass-events',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  async (req, res, next) => {
    try {
      const data = await SecondReviewService.listEvents(req.params.ticketId, {
        sha: req.query.sha,
        limit: req.query.limit,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/review/approve:
 *   post:
 *     tags: [Tickets]
 *     summary: Approve a reviewed ticket into human approval
 *     description: >
 *       Moves a `status=review`, `phase=review` ticket to `human_approval`
 *       after the harness reviewer approved it. Agents can never transition to
 *       `done`; a human still approves and merges. The fg-51 traceability gate
 *       applies like any other entry to `human_approval`. For a reviewer-agent
 *       caller on an `auto_approve` or `auto_merge_low_risk` project, the
 *       backend records the autonomy decision and only auto-transitions when
 *       the canary stage, allowlist, evidence gate and deterministic gates
 *       pass (`auto_approve`/`allow`); otherwise it returns 409 and leaves the
 *       ticket in review for human approval. Human callers and `off`/`shadow`
 *       projects keep the existing behavior.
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
 *     responses:
 *       200:
 *         description: Phase transitioned to human_approval
 *       400:
 *         description: The agent caller omitted `attempt_id`
 *       404:
 *         description: Ticket not found
 *       409:
 *         description: The ticket status or phase is not review, the attempt is not a completed approve, the traceability gate blocks, or a canary auto-approval gate blocked the agent transition (`CANARY_NOT_ENABLED`/`AUTO_APPROVE_BLOCKED`)
 */
router.post(
  '/:ticketId/review/approve',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  async (req, res, next) => {
    try {
      const ticket = await pool.query(
        'SELECT status FROM tickets WHERE id = $1 AND deleted_at IS NULL',
        [req.params.ticketId]
      );
      if (ticket.rows.length === 0) throw new NotFoundError('Ticket not found');
      if (ticket.rows[0].status !== 'review') {
        throw new ConflictError(
          `Cannot approve a ticket with status '${ticket.rows[0].status}'`
        );
      }
      const actorType = req.agent ? 'agent' : 'human';
      const actorId = req.agent
        ? req.agent.id
        : (req.user?.userId ?? req.user?.id ?? null);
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
      let reviewedAttemptSha = null;
      if (attemptId) {
        const attempt = await ReviewAttemptStore.findById(attemptId);
        if (!attempt || String(attempt.ticket_id) !== String(req.params.ticketId)) {
          throw new NotFoundError('Review attempt not found for this ticket');
        }
        if (attempt.status !== 'completed' || attempt.verdict !== 'approve') {
          throw new ConflictError(
            'Only a completed approve attempt can be used for approval'
          );
        }
        reviewedAttemptSha = attempt.reviewed_sha || null;
      }
      const qaGate = await QaVerificationService.evaluateGate(
        req.params.ticketId, reviewedAttemptSha, { db: pool });
      if (qaGate.required && !qaGate.passed) {
        const error = new ConflictError(
          qaGate.reason === 'qa_not_passed'
            ? 'Behavioral QA did not pass for the current head SHA'
            : 'A behavioral QA pass is required for the current head SHA'
        );
        error.code = 'QA_GATE_BLOCKED';
        error.details = { reason: qaGate.reason, qaGate };
        throw error;
      }
      const approvalGate = actorType === 'agent'
        ? await AutonomyGateService.reviewApprovalGate(
          req.params.ticketId,
          { actorType, actorId, reviewedSha: reviewedAttemptSha })
        : { applies: false };
      if (approvalGate.applies && !approvalGate.approved) {
        const reasons = Array.isArray(approvalGate.reasons) ? approvalGate.reasons : [];
        const codes = new Set(reasons.map((reason) => reason.code));
        const canaryBlocked = codes.has('canary_not_enabled');
        const error = new ConflictError(
          canaryBlocked
            ? 'The canary rollout keys do not enable auto-approval'
            : 'The auto-approval gates blocked the reviewer transition'
        );
        error.code = canaryBlocked ? 'CANARY_NOT_ENABLED' : 'AUTO_APPROVE_BLOCKED';
        error.details = {
          decision: approvalGate.decision,
          reasons,
          reviewedSha: approvalGate.reviewedSha || null,
        };
        throw error;
      }
      const metadata = approvalGate.applies
        ? {
          source: 'auto_approve',
          attemptId,
          autonomyDecisionId: approvalGate.decisionId || null,
          autonomyDecision: approvalGate.decision,
          reviewedSha: approvalGate.reviewedSha || null,
        }
        : { source: 'review_harness', attemptId };
      const result = await phaseService.transition(
        req.params.ticketId,
        'human_approval',
        actorType,
        actorId,
        metadata,
        { reviewedSha: reviewedAttemptSha }
      );
      if (approvalGate.applies) {
        result.autonomy = {
          decisionId: approvalGate.decisionId || null,
          decision: approvalGate.decision,
          reviewedSha: approvalGate.reviewedSha || null,
        };
      }
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * Load an attempt and reject one that belongs to another ticket, so a runtime
 * with a grant cannot read or complete a sibling project's review.
 */
async function attemptForTicket(ticketId, attemptId) {
  const attempt = await ReviewAttemptStore.findById(attemptId);
  if (!attempt || String(attempt.ticket_id) !== String(ticketId)) {
    throw new NotFoundError('Review attempt not found for this ticket');
  }
  return attempt;
}

module.exports = router;
