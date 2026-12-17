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
 *     summary: Read the project Jenkins CI configuration (secrets masked)
 *   put:
 *     tags: [CI]
 *     summary: Create or update the project Jenkins CI configuration
 * /projects/{projectId}/ci-config/test:
 *   post:
 *     tags: [CI]
 *     summary: Test the configured Jenkins connection and default job
 * /projects/{projectId}/ci-config/webhook-secret:
 *   post:
 *     tags: [CI]
 *     summary: Generate or rotate the project Jenkins webhook secret (revealed once)
 *   delete:
 *     tags: [CI]
 *     summary: Clear the project Jenkins webhook secret
 * /tickets/{ticketId}/ci/builds:
 *   post:
 *     tags: [CI]
 *     summary: Trigger an allowlisted Jenkins build for the ticket head SHA
 *   get:
 *     tags: [CI]
 *     summary: List Jenkins builds linked to the ticket
 * /tickets/{ticketId}/ci/builds/{buildId}:
 *   get:
 *     tags: [CI]
 *     summary: Read a linked Jenkins build status
 * /tickets/{ticketId}/ci/builds/{buildId}/logs:
 *   get:
 *     tags: [CI]
 *     summary: Read a bounded redacted chunk of Jenkins build logs
 * /ci/jenkins/webhook/{projectId}:
 *   post:
 *     tags: [CI]
 *     summary: Receive a signed Jenkins build-status webhook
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
