const express = require('express');
const router = express.Router();
const { verifyToken, verifyTokenOrAgent } = require('../middleware/auth');
const { requireRuntime, requireTicketGrant } = require('../middleware/agentRole');
const { forTicketParam } = require('../middleware/agentProjectScope');
const { validate, validatePathParams } = require('../middleware/validate');
const agentEnrollmentRateLimit = require('../middleware/agentEnrollmentRateLimit');
const { pathParams } = require('../validators/pathParams');
const {
  ciConfigUpdateSchema,
  ciTestSchema,
  triggerBuildSchema,
  listBuildsSchema,
  logQuerySchema,
} = require('../validators/ci');
const CiIntegrationService = require('../services/CiIntegrationService');

const triggerWindowMs = 60 * 1000;
const triggerMax = (() => {
  const parsed = Number(process.env.CI_TRIGGER_RATE_LIMIT_PER_MINUTE);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 1000 ? parsed : 20;
})();
const ciTriggerRateLimit = agentEnrollmentRateLimit({
  max: triggerMax,
  windowMs: triggerWindowMs,
  scope: 'ci-trigger',
  keyFn: (req) => `project:${req.ticketProjectId ?? req.params.ticketId ?? 'unknown'}`,
});

/**
 * fg-140: only a running worker runtime may trigger/retry Jenkins builds.
 * JWT operators, legacy agent keys and reviewer runtimes are denied; status
 * and log reads remain available to worker/reviewer runtimes and members.
 */
function requireWorkerRuntime(req, res, next) {
  if (!req.runtime || req.runtime.status !== 'running' || req.runtime.role !== 'worker') {
    return res.status(403).json({
      success: false,
      error: {
        code: 'RUNTIME_REQUIRED',
        message: 'A running worker runtime is required to trigger Jenkins builds',
      },
    });
  }
  return next();
}


/**
 * @openapi
 * /projects/{projectId}/ci-config:
 *   get:
 *     tags: [CI]
 *     operationId: getProjectCiConfig
 *     summary: Read the project Jenkins CI configuration (secrets masked)
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Masked Jenkins configuration
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/ProjectCiConfig' }
 *       401: { description: Authentication required }
 *       403: { description: Project membership required }
 *       404: { description: Project not found }
 *   put:
 *     tags: [CI]
 *     operationId: updateProjectCiConfig
 *     summary: Create or update the project Jenkins CI configuration
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ProjectCiConfigUpdate' }
 *     responses:
 *       200:
 *         description: Saved masked Jenkins configuration
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/ProjectCiConfig' }
 *       400: { description: Invalid configuration }
 *       401: { description: Authentication required }
 *       403: { description: Project owner or administrator membership required }
 *       404: { description: Project not found }
 *   delete:
 *     tags: [CI]
 *     operationId: deleteProjectCiConfig
 *     summary: Delete the project Jenkins CI configuration
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Deleted CI configuration state
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/ProjectCiConfig' }
 *       401: { description: Authentication required }
 *       403: { description: Project owner or administrator membership required }
 *       404: { description: Project not found }
 * /projects/{projectId}/ci-config/test:
 *   post:
 *     tags: [CI]
 *     operationId: testProjectCiConfig
 *     summary: Test the configured Jenkins connection and default job
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ProjectCiConfigUpdate' }
 *     responses:
 *       200:
 *         description: Connection test result
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/ProjectCiTestResult' }
 *       400: { description: Missing or invalid candidate configuration }
 *       401: { description: Authentication required }
 *       403: { description: Project owner or administrator membership required }
 *       404: { description: Project not found }
 *       502: { description: Jenkins connection test failed }
 * /projects/{projectId}/ci-config/webhook-secret:
 *   post:
 *     tags: [CI]
 *     operationId: generateProjectCiWebhookSecret
 *     summary: Generate or rotate the project Jenkins webhook secret (revealed once)
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: New one-time webhook secret
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/ProjectCiWebhookSecret' }
 *       401: { description: Authentication required }
 *       403: { description: Project owner or administrator membership required }
 *       404: { description: CI configuration not found }
 *   delete:
 *     tags: [CI]
 *     operationId: clearProjectCiWebhookSecret
 *     summary: Clear the project Jenkins webhook secret
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Webhook secret cleared
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/ProjectCiWebhookSecret' }
 *       401: { description: Authentication required }
 *       403: { description: Project owner or administrator membership required }
 *       404: { description: CI configuration not found }
 * /tickets/{ticketId}/ci/builds:
 *   post:
 *     tags: [CI]
 *     operationId: triggerTicketCiBuild
 *     summary: Trigger an allowlisted Jenkins build for the ticket head SHA
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CiTriggerRequest' }
 *     responses:
 *       201:
 *         description: Created or reused idempotent CI build
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CiBuild' }
 *       400: { description: Invalid job or SHA }
 *       401: { description: Authentication required }
 *       403: { description: Running worker runtime and ticket grant required }
 *       404: { description: Ticket or project not found }
 *       409: { description: CI disabled or build conflict }
 *       502: { description: Jenkins trigger failed }
 *   get:
 *     tags: [CI]
 *     operationId: listTicketCiBuilds
 *     summary: List Jenkins builds linked to the ticket
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0, maximum: 10000, default: 0 }
 *     responses:
 *       200:
 *         description: Paginated ticket CI builds
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CiBuildList' }
 *       401: { description: Authentication required }
 *       403: { description: Worker/reviewer runtime grant or project membership required }
 *       404: { description: Ticket not found }
 * /tickets/{ticketId}/ci/builds/{buildId}:
 *   get:
 *     tags: [CI]
 *     operationId: getTicketCiBuild
 *     summary: Read a linked Jenkins build status
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: buildId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Normalized build status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CiBuild' }
 *       401: { description: Authentication required }
 *       403: { description: Worker/reviewer runtime grant or project membership required }
 *       404: { description: Ticket or build not found }
 * /tickets/{ticketId}/ci/builds/{buildId}/logs:
 *   get:
 *     tags: [CI]
 *     operationId: getTicketCiBuildLogs
 *     summary: Read a bounded redacted chunk of Jenkins build logs
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: buildId
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0, default: 0 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 65536, default: 32768 }
 *     responses:
 *       200:
 *         description: Bounded redacted log chunk
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CiBuildLogs' }
 *       400: { description: Invalid offset/limit }
 *       401: { description: Authentication required }
 *       403: { description: Worker/reviewer runtime grant or project membership required }
 *       404: { description: Ticket, build or CI config not found }
 *       409: { description: Build has not started yet }
 *       502: { description: Jenkins log fetch failed }
 * /ci/jenkins/webhook/{projectId}:
 *   post:
 *     tags: [CI]
 *     operationId: receiveCiJenkinsWebhook
 *     summary: Receive a signed Jenkins build-status webhook
 *     description: >
 *       Verifies the HMAC signature over the raw request body using the
 *       project's one-time-configured webhook secret before validating and
 *       persisting delivery idempotency.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: header
 *         name: X-Vibecode-Signature
 *         required: true
 *         schema: { type: string }
 *       - in: header
 *         name: X-Vibecode-Delivery
 *         required: true
 *         schema: { type: string, maxLength: 200 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               jobPath: { type: string }
 *               job_path: { type: string }
 *               buildNumber: { type: integer }
 *               build_number: { type: integer }
 *               queueId: { type: integer }
 *               queue_id: { type: integer }
 *               headSha: { type: string }
 *               head_sha: { type: string }
 *               status:
 *                 type: string
 *                 enum: [queued, running, success, failure, unstable, aborted, error]
 *               result:
 *                 type: string
 *                 enum: [success, failure, unstable, aborted, not_built]
 *               building: { type: boolean }
 *               errorCode: { type: string, maxLength: 64 }
 *               error_code: { type: string, maxLength: 64 }
 *               errorMessage: { type: string, maxLength: 1000 }
 *               error_message: { type: string, maxLength: 1000 }
 *     responses:
 *       200:
 *         description: Webhook accepted, applied, ignored or duplicate no-op
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CiWebhookAck' }
 *       400: { description: Invalid JSON, delivery header or payload fields }
 *       401: { description: Missing or invalid signature }
 *       404: { description: Project or configured webhook not found }
 */
router.get(
  '/projects/:projectId/ci-config',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  async (req, res, next) => {
    try {
      const data = await CiIntegrationService.getConfig(req.user, req.params.projectId);
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.put(
  '/projects/:projectId/ci-config',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ body: ciConfigUpdateSchema }),
  async (req, res, next) => {
    try {
      const data = await CiIntegrationService.upsertConfig(
        req.user, req.params.projectId, req.body
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.delete(
  '/projects/:projectId/ci-config',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  async (req, res, next) => {
    try {
      const data = await CiIntegrationService.deleteConfig(req.user, req.params.projectId);
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.post(
  '/projects/:projectId/ci-config/test',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ body: ciTestSchema }),
  async (req, res, next) => {
    try {
      const data = await CiIntegrationService.testConfig(
        req.user, req.params.projectId, req.body
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.post(
  '/projects/:projectId/ci-config/webhook-secret',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  async (req, res, next) => {
    try {
      const data = await CiIntegrationService.generateWebhookSecret(
        req.user, req.params.projectId
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.delete(
  '/projects/:projectId/ci-config/webhook-secret',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  async (req, res, next) => {
    try {
      const data = await CiIntegrationService.clearWebhookSecret(
        req.user, req.params.projectId
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.post(
  '/tickets/:ticketId/ci/builds',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  validatePathParams({ ticketId: pathParams.ticketId }),
  requireWorkerRuntime,
  ciTriggerRateLimit,
  requireTicketGrant('worker'),
  validate({ body: triggerBuildSchema }),
  async (req, res, next) => {
    try {
      const data = await CiIntegrationService.triggerBuild({
        ticketId: req.params.ticketId,
        requestedSha: req.body.sha ?? null,
        job: req.body.job ?? null,
        actorType: req.agent ? 'agent' : 'human',
        actorId: req.runtime?.id ?? req.agent?.id ?? req.user?.userId ?? req.user?.id ?? null,
        runtimeId: req.runtime?.id ?? null,
        userId: req.agent ? null : (req.user?.userId ?? req.user?.id ?? null),
      });
      res.status(201).json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/ci/builds',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  validatePathParams({ ticketId: pathParams.ticketId }),
  requireTicketGrant('worker', 'reviewer'),
  validate({ query: listBuildsSchema }),
  async (req, res, next) => {
    try {
      if (req.agent && !req.runtime) {
        return res.status(400).json({
          success: false,
          error: { code: 'RUNTIME_REQUIRED', message: 'A running runtime is required' },
        });
      }
      const actor = req.runtime
        ? { __runtimeActor: req.runtime.id }
        : req.user;
      const data = await CiIntegrationService.listBuilds(
        actor, req.params.ticketId, {
          limit: req.query.limit,
          offset: req.query.offset,
        }
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/ci/builds/:buildId',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  validatePathParams({ ticketId: pathParams.ticketId, buildId: pathParams.buildId }),
  requireTicketGrant('worker', 'reviewer'),
  async (req, res, next) => {
    try {
      if (req.agent && !req.runtime) {
        return res.status(400).json({
          success: false,
          error: { code: 'RUNTIME_REQUIRED', message: 'A running runtime is required' },
        });
      }
      const actor = req.runtime ? { __runtimeActor: req.runtime.id } : req.user;
      const data = await CiIntegrationService.getBuild(
        actor, req.params.ticketId, req.params.buildId
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.get(
  '/tickets/:ticketId/ci/builds/:buildId/logs',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  validatePathParams({ ticketId: pathParams.ticketId, buildId: pathParams.buildId }),
  requireTicketGrant('worker', 'reviewer'),
  validate({ query: logQuerySchema }),
  async (req, res, next) => {
    try {
      if (req.agent && !req.runtime) {
        return res.status(400).json({
          success: false,
          error: { code: 'RUNTIME_REQUIRED', message: 'A running runtime is required' },
        });
      }
      const actor = req.runtime ? { __runtimeActor: req.runtime.id } : req.user;
      const data = await CiIntegrationService.getLogs(
        actor, req.params.ticketId, req.params.buildId, {
          offset: req.query.offset,
          limit: req.query.limit,
        }
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

router.post(
  '/ci/jenkins/webhook/:projectId',
  validatePathParams({ projectId: pathParams.projectId }),
  async (req, res, next) => {
    try {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : '');
      const data = await CiIntegrationService.receiveWebhook(
        req.params.projectId, req.headers, rawBody
      );
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
);

module.exports = router;
