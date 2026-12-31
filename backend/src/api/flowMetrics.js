const express = require('express');
const router = express.Router();
const FlowMetricsService = require('../services/FlowMetricsService');
const ProjectAccessService = require('../services/ProjectAccessService');
const { verifyToken } = require('../middleware/auth');
const { requireAnyPermission } = require('../middleware/permissions');
const { validate } = require('../middleware/validate');
const { flowQuerySchema } = require('../validators/flowMetrics');
const { ForbiddenError } = require('../errors/HttpError');

/**
 * The Prometheus scrape token is never a user credential. Reject it before
 * JWT verification so a misconfigured client cannot use it on this route.
 */
function rejectMetricsToken(req, res, next) {
  const configured = process.env.METRICS_TOKEN;
  if (!configured) return next();
  const authorization = req.headers.authorization || '';
  const bearer = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : null;
  const metricsHeader = req.headers['x-metrics-token'];
  if (bearer === configured || metricsHeader === configured || metricsHeader) {
    return res.status(401).json({
      success: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'METRICS_TOKEN is not accepted for user flow metrics',
      },
    });
  }
  return next();
}

/**
 * @openapi
 * /metrics/flow:
 *   get:
 *     tags: [Metrics]
 *     summary: Read-only flow and harness observability metrics
 *     description: |
 *       Project-scoped (or super_admin global) flow metrics. Stage counts use
 *       the canonical deriveStage precedence in JavaScript; optional sources
 *       degrade to null instead of fabricating zero. Requires a user JWT with
 *       DASHBOARD_READ and project membership; METRICS_TOKEN is rejected here
 *       and remains scoped to the Prometheus /metrics scrape.
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: projectId
 *         required: false
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: window
 *         required: false
 *         schema: { type: string, enum: [24h, 7d, 30d, 90d], default: 7d }
 *     responses:
 *       200:
 *         description: Flow metrics payload
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/FlowMetrics' }
 *       400:
 *         description: Invalid query parameters
 *       401:
 *         description: Missing or invalid user JWT (METRICS_TOKEN is not accepted)
 *       403:
 *         description: Missing DASHBOARD_READ, non-member project access or non-super_admin global view
 *       404:
 *         description: Project not found
 */
router.get(
  '/flow',
  rejectMetricsToken,
  verifyToken,
  requireAnyPermission('DASHBOARD_READ'),
  validate({ query: flowQuerySchema }),
  async (req, res, next) => {
    try {
      const projectId = req.query.projectId === undefined
        ? null
        : Number(req.query.projectId);
      const window = req.query.window || '7d';
      const role = req.user && req.user.role;
      const userId = ProjectAccessService.actorUserId(req.user);
      if (projectId === null) {
        if (role !== 'super_admin') {
          throw new ForbiddenError('Global flow metrics require super_admin');
        }
      } else {
        await ProjectAccessService.assertProjectMember(userId, projectId, { role });
      }
      const data = await FlowMetricsService.getFlowMetrics({ projectId, window });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
