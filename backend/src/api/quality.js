const express = require('express');
const router = express.Router();
const QualityTrendsService = require('../services/QualityTrendsService');
const PermissionService = require('../services/PermissionService');
const { pool } = require('../db');
const { verifyToken } = require('../middleware/auth');
const { validate, validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const { qualityTrendsQuerySchema } = require('../validators/quality');
const { ForbiddenError, NotFoundError } = require('../errors/HttpError');
const logger = require('../utils/logger');

/**
 * fg-171 (fg-37 D1 / fg-161 D1): project-scoped read-only quality trends.
 *
 * Operators are project members (or super_admin) with DASHBOARD_READ. Agent
 * API keys are rejected because the view is an operator dashboard, not an
 * agent control plane. Every query inside QualityTrendsService filters by the
 * path project id.
 */

const OPERATOR_ROLES = new Set(['super_admin', 'project_admin', 'member']);

async function requireProjectReadAccess(req, res, next) {
  try {
    if (req.agent) {
      throw new ForbiddenError('Operator JWT required');
    }
    const role = req.user?.role;
    const userId = req.user?.userId || req.user?.id;
    if (!role || !userId || !OPERATOR_ROLES.has(role)) {
      throw new ForbiddenError('Operator permission required');
    }
    if (!(await PermissionService.hasPermission(role, 'DASHBOARD_READ'))) {
      throw new ForbiddenError('Permission DASHBOARD_READ required');
    }
    if (role === 'super_admin') {
      return next();
    }
    const projectId = Number(req.params.projectId);
    const access = await pool.query(
      `SELECT p.owner_id,
              EXISTS (
                SELECT 1 FROM project_memberships pm
                WHERE pm.project_id = p.id AND pm.user_id = $2
              ) AS is_member
         FROM projects p
        WHERE p.id = $1`,
      [projectId, userId]
    );
    if (access.rows.length === 0) {
      throw new NotFoundError('Project not found');
    }
    if (String(access.rows[0].owner_id) !== String(userId)
        && !access.rows[0].is_member) {
      throw new ForbiddenError('Not a member of this project');
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

/**
 * @openapi
 * /projects/{projectId}/quality/trends:
 *   get:
 *     tags: [Eval]
 *     summary: Project-scoped quality trends (eval, calibration, judge, QA)
 *     description: >
 *       Read-only aggregate over existing eval_runs, harness_runs and
 *       qa_verifications rows for a bounded time window. Missing tables and
 *       empty windows return null/empty values, never fabricated scores, and
 *       all labels/reasons are bounded and redacted. Composite completion-judge
 *       complete/score values are null because current stored data only records
 *       incomplete/failed outcomes.
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: days
 *         schema: { type: integer, minimum: 1, maximum: 366, default: 30 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 50 }
 *       - in: query
 *         name: profileId
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Bounded quality trends payload
 *       400:
 *         description: Invalid query or date range
 *       403:
 *         description: Not a project member or missing DASHBOARD_READ
 *       404:
 *         description: Project not found
 */
router.get(
  '/:projectId/quality/trends',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ query: qualityTrendsQuerySchema }),
  requireProjectReadAccess,
  async (req, res, next) => {
    try {
      const data = await QualityTrendsService.getProjectTrends(req.params.projectId, {
        from: req.query.from,
        to: req.query.to,
        days: req.query.days,
        limit: req.query.limit,
        profileId: req.query.profileId,
      });
      res.json({ success: true, data });
    } catch (error) {
      logger.error('GET /projects/:projectId/quality/trends failed:', error);
      next(error);
    }
  }
);

module.exports = router;
