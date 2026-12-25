const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth');
const ProviderService = require('../services/ProviderService');
const { pool } = require('../db');
const { ForbiddenError, ValidationError } = require('../errors/HttpError');

/**
 * @openapi
 * /providers/resolve:
 *   post:
 *     tags: [Providers]
 *     summary: Resolve provider for a ticket
 *     description: Selects a verified registry model by role or phase. Legacy labels/priority routing is not used.
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               phase: { type: string, description: Ticket phase used to pick the role when `role` is omitted }
 *               role: { type: string, enum: [worker, reviewer, planner] }
 *               project_id:
 *                 description: Optional project scope; must be owned by or visible to the caller
 *                 oneOf:
 *                   - { $ref: '#/components/schemas/NumericId' }
 *                   - { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: Resolved provider config
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   required: [provider, endpoint_url, model, api_key, max_tokens, temperature, is_fallback]
 *                   properties:
 *                     provider:
 *                       type: string
 *                       description: Registered provider type (for example openai, anthropic or opencode-go)
 *                     endpoint_url:
 *                       type: string
 *                       nullable: true
 *                       description: Resolved inference endpoint; null when the provider has no configured/default endpoint
 *                     model:
 *                       type: string
 *                       description: Verified registry model selected for the requested role or phase
 *                     api_key:
 *                       type: string
 *                       description: Decrypted provider credential for the authorized caller; never log or persist it
 *                     max_tokens: { type: integer, minimum: 1 }
 *                     temperature: { type: number, minimum: 0 }
 *                     is_fallback: { type: boolean }
 *       400:
 *         description: Invalid project id or request
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, error]
 *               properties:
 *                 success: { type: boolean, enum: [false] }
 *                 error: { $ref: '#/components/schemas/Error' }
 *       401:
 *         description: Authentication required (legacy string error shape from verifyToken)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [error]
 *               properties:
 *                 error:
 *                   type: string
 *                   enum:
 *                     - Missing authentication token
 *                     - Invalid authentication token
 *       403:
 *         description: Caller cannot access the requested project
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, error]
 *               properties:
 *                 success: { type: boolean, enum: [false] }
 *                 error: { $ref: '#/components/schemas/Error' }
 *       500:
 *         description: No active verified provider configuration could be resolved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, error]
 *               properties:
 *                 success: { type: boolean, enum: [false] }
 *                 error: { $ref: '#/components/schemas/Error' }
 */
router.post('/resolve', verifyToken, async (req, res, next) => {
  try {
    const rawProjectId = req.body.project_id;
    if (rawProjectId != null && !/^\d+$/.test(String(rawProjectId))) {
      throw new ValidationError('project_id must be a positive integer');
    }
    const projectId = rawProjectId == null ? null : Number(rawProjectId);

    if (projectId != null && req.user.role !== 'super_admin') {
      const access = await pool.query(
        `SELECT 1 FROM projects p
         WHERE p.id = $1
           AND (p.owner_id = $2
                OR ($3 IN ('project_admin','super_admin')
                    AND EXISTS (SELECT 1 FROM project_memberships m
                                WHERE m.project_id = p.id AND m.user_id = $2)))`,
        [projectId, req.user.userId, req.user.role]
      );
      if (access.rows.length === 0) {
        throw new ForbiddenError('Not a member of this project');
      }
    }

    // Model selection is by role/phase; fg-38 owns label/priority routing.
    const ticketInfo = {
      phase: req.body.phase || 'backlog',
      role: req.body.role,
    };
    const config = await ProviderService.resolveProvider(ticketInfo, projectId, req.user.userId);
    res.json({ success: true, data: config });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
