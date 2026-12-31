const express = require('express');
const router = express.Router();
const FleetHealthService = require('../services/FleetHealthService');
const PermissionService = require('../services/PermissionService');
const { pool } = require('../db');
const { verifyToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { fleetHealthQuerySchema } = require('../validators/fleetHealth');
const { ForbiddenError, NotFoundError } = require('../errors/HttpError');

/**
 * Bounded, read-only fleet health API (fg-54 D13 / fg-179).
 *
 * Aggregate views are project-scoped for project members and global only for
 * super admins. Members and project admins without a project filter see only
 * the nodes/projects they can already access through the agent fleet.
 */

const OPERATOR_ROLES = new Set(['super_admin', 'project_admin', 'member']);

async function resolveScope(req) {
  const role = req.user?.role;
  const rawUserId = req.user?.userId ?? req.user?.id;
  if (!role || rawUserId == null || !OPERATOR_ROLES.has(role)) {
    throw new ForbiddenError('Operator permission required');
  }
  if (!(await PermissionService.hasPermission(role, 'DASHBOARD_READ'))) {
    throw new ForbiddenError('Permission DASHBOARD_READ required');
  }
  const userId = rawUserId;
  const rawProjectId = req.query.projectId;
  const projectId = rawProjectId == null ? null : Number(rawProjectId);
  if (role === 'super_admin') {
    return { projectId, userId, allProjects: projectId == null };
  }
  if (projectId != null) {
    const result = await pool.query(
      `SELECT p.owner_id,
              EXISTS (
                SELECT 1 FROM project_memberships pm
                WHERE pm.project_id = p.id AND pm.user_id = $2
              ) AS is_member
       FROM projects p
       WHERE p.id = $1`,
      [projectId, userId]
    );
    if (result.rows.length === 0) {
      throw new NotFoundError('Project not found');
    }
    const { owner_id: ownerId, is_member: isMember } = result.rows[0];
    if (String(ownerId) !== String(userId) && !isMember) {
      throw new ForbiddenError('Not a member of this project');
    }
    return { projectId, userId, allProjects: false };
  }
  return { projectId: null, userId, allProjects: false };
}

/**
 * @openapi
 * /fleet/health:
 *   get:
 *     tags: [Harness]
 *     summary: Bounded fleet health and alerts (node down, runtime crash loops, model verification failures)
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: projectId
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: severity
 *         schema: { type: string, enum: [warning, critical] }
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [node_down, runtime_crash_loop, model_verification_failure] }
 *       - in: query
 *         name: nodeId
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: runtimeId
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200 }
 *     responses:
 *       200:
 *         description: Bounded fleet health snapshot
 *       400:
 *         description: Invalid query
 *       403:
 *         description: Operator permission or project membership required
 *       404:
 *         description: Project not found
 */
router.get(
  '/health',
  verifyToken,
  validate({ query: fleetHealthQuerySchema }),
  async (req, res, next) => {
    try {
      const scope = await resolveScope(req);
      const filters = {
        severity: req.query.severity || null,
        kind: req.query.kind || null,
        nodeId: req.query.nodeId ?? null,
        runtimeId: req.query.runtimeId ?? null,
        limit: req.query.limit != null ? Number(req.query.limit) : null,
      };
      const data = await FleetHealthService.getHealth({ scope, filters });
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
