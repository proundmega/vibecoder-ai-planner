const express = require('express');
const router = express.Router();
const EvalService = require('../services/EvalService');
const PermissionService = require('../services/PermissionService');
const { pool } = require('../db');
const { verifyToken, verifyTokenOrAgent } = require('../middleware/auth');
const { forProjectParam, forbidPoolLease } = require('../middleware/agentProjectScope');
const { requireRuntime, requireProjectGrant } = require('../middleware/agentRole');
const { validate, validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const {
  ingestRunSchema,
  listRunsQuerySchema,
  trendQuerySchema,
  evalRunIdParam,
} = require('../validators/eval');
const { ForbiddenError, NotFoundError } = require('../errors/HttpError');
const logger = require('../utils/logger');

/**
 * fg-37 evaluation harness API.
 *
 * Ingest is project-scoped to a running node runtime with a project grant.
 * Operator reads are project-member JWT only and every query filters by the
 * path project id, so one project cannot read or feed another's history.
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
    if (String(access.rows[0].owner_id) !== String(userId) && !access.rows[0].is_member) {
      throw new ForbiddenError('Not a member of this project');
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

function requireAgentActor(req) {
  if (!req.agent || !req.runtime || !req.runtime.id) {
    throw new ForbiddenError('Agent runtime required');
  }
  return req.runtime.id;
}

/**
 * @openapi
 * /projects/{projectId}/eval/runs:
 *   post:
 *     tags: [Eval]
 *     summary: Ingest or replay a project-scoped evaluation run
 *     description: >
 *       Persists a project-scoped run and its task rows. Retrying the same
 *       project runKey with an identical payload returns 200 and the existing
 *       run with replayed=true; a changed payload under the same key returns
 *       409 IDEMPOTENCY_CONFLICT.
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [runKey, configHash, startedAt, tasks]
 *             properties:
 *               runKey: { type: string, maxLength: 128 }
 *               kind: { type: string, enum: [coding, adversarial, calibration], default: coding }
 *               configHash: { type: string, maxLength: 128 }
 *               model: { type: string, maxLength: 200, nullable: true }
 *               provider: { type: string, maxLength: 200, nullable: true }
 *               promptVersion: { type: string, maxLength: 200, nullable: true }
 *               startedAt: { type: string, format: date-time }
 *               finishedAt: { type: string, format: date-time, nullable: true }
 *               passRate: { type: number, minimum: 0, maximum: 1, nullable: true }
 *               verifyPassRate: { type: number, minimum: 0, maximum: 1, nullable: true }
 *               avgCostUsd: { type: number, minimum: 0, nullable: true }
 *               avgTokens: { type: integer, minimum: 0, nullable: true }
 *               avgDurationMs: { type: integer, minimum: 0, nullable: true }
 *               metadata: { type: object, additionalProperties: true }
 *               tasks:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 500
 *                 items:
 *                   type: object
 *                   required: [taskId, passed]
 *                   properties:
 *                     taskId: { type: string, maxLength: 128 }
 *                     passed: { type: boolean }
 *                     guardBlocked: { type: boolean, nullable: true }
 *                     verifyPassed: { type: boolean, nullable: true }
 *                     costUsd: { type: number, minimum: 0, nullable: true }
 *                     tokens: { type: integer, minimum: 0, nullable: true }
 *                     durationMs: { type: integer, minimum: 0, nullable: true }
 *                     diff: { type: object, additionalProperties: true }
 *                     failureReasons:
 *                       type: array
 *                       maxItems: 100
 *                       items: { type: string, maxLength: 500 }
 *                     logsPath: { type: string, maxLength: 1024, nullable: true }
 *     responses:
 *       201:
 *         description: Eval run stored
 *       200:
 *         description: Existing run replayed for an identical runKey payload
 *       400:
 *         description: Validation error
 *       401:
 *         description: Missing authentication
 *       403:
 *         description: Agent runtime, project scope or project grant denied
 *       409:
 *         description: Run-key payload conflict or duplicate task id
 */
router.post(
  '/:projectId/eval/runs',
  verifyTokenOrAgent,
  forbidPoolLease,
  validatePathParams({ projectId: pathParams.projectId }),
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker', 'reviewer', 'planner'),
  validate({ body: ingestRunSchema }),
  async (req, res, next) => {
    try {
      requireAgentActor(req);
      const result = await EvalService.ingestRun(req.params.projectId, req.body);
      res.status(result.replayed ? 200 : 201).json({
        success: true,
        data: {
          ...result.run,
          tasks: result.tasks,
          replayed: result.replayed,
        },
      });
    } catch (error) {
      logger.error('POST /projects/:projectId/eval/runs failed:', error);
      next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/eval/runs:
 *   get:
 *     tags: [Eval]
 *     summary: List project-scoped evaluation runs
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [coding, adversarial, calibration] }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0, maximum: 1000000, default: 0 }
 *     responses:
 *       200:
 *         description: Project-scoped runs ordered newest first
 *       400:
 *         description: Invalid query
 *       403:
 *         description: Not a project member or operator
 */
router.get(
  '/:projectId/eval/runs',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ query: listRunsQuerySchema }),
  requireProjectReadAccess,
  async (req, res, next) => {
    try {
      const runs = await EvalService.listRuns(req.params.projectId, {
        kind: req.query.kind,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      res.json({ success: true, data: runs });
    } catch (error) {
      logger.error('GET /projects/:projectId/eval/runs failed:', error);
      next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/eval/runs/{id}:
 *   get:
 *     tags: [Eval]
 *     summary: Read one evaluation run with task rows and JSON/Markdown report
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Run, ordered tasks and bounded/redacted report
 *       400:
 *         description: Invalid path parameters
 *       403:
 *         description: Not a project member or operator
 *       404:
 *         description: Run not found in this project
 */
router.get(
  '/:projectId/eval/runs/:id',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId, id: evalRunIdParam }),
  requireProjectReadAccess,
  async (req, res, next) => {
    try {
      const data = await EvalService.getRun(req.params.projectId, req.params.id);
      res.json({ success: true, data });
    } catch (error) {
      logger.error('GET /projects/:projectId/eval/runs/:id failed:', error);
      next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/eval/trends:
 *   get:
 *     tags: [Eval]
 *     summary: Read the project evaluation metric trend series
 *     description: >
 *       Returns up to limit most recent matching runs in chronological order
 *       by completion time (oldest to newest) for charting.
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: kind
 *         schema: { type: string, enum: [coding, adversarial, calibration] }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *     responses:
 *       200:
 *         description: Ordered trend points (empty array when no runs exist)
 *       400:
 *         description: Invalid query
 *       403:
 *         description: Not a project member or operator
 */
router.get(
  '/:projectId/eval/trends',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ query: trendQuerySchema }),
  requireProjectReadAccess,
  async (req, res, next) => {
    try {
      const trends = await EvalService.getTrends(req.params.projectId, {
        kind: req.query.kind,
        limit: req.query.limit,
      });
      res.json({ success: true, data: trends });
    } catch (error) {
      logger.error('GET /projects/:projectId/eval/trends failed:', error);
      next(error);
    }
  }
);

module.exports = router;
