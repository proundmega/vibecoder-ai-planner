const express = require('express');
const UserApiTokenService = require('../services/UserApiTokenService');
const { verifyToken, requireJwtSession } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { createApiTokenSchema, rotateApiTokenSchema } = require('../validators/userApiTokens');

const router = express.Router();

router.use(verifyToken, requireJwtSession);

/**
 * @openapi
 * /user/api-tokens:
 *   get:
 *     tags: [Auth]
 *     summary: List the signed-in user's personal API tokens
 *     description: >
 *       Returns metadata only. The raw token is shown once when created and
 *       only its SHA-256 hash is stored. API tokens cannot call this route.
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Token metadata list
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [id, name, prefix, scopes, expiresAt, revokedAt, lastUsedAt, createdAt, active, rotatedFromId, replacedByTokenId]
 *                     properties:
 *                       id: { $ref: '#/components/schemas/NumericId' }
 *                       name: { type: string }
 *                       prefix: { type: string }
 *                       scopes:
 *                         type: array
 *                         items: { type: string, enum: [read, write] }
 *                       expiresAt: { type: string, format: date-time, nullable: true }
 *                       revokedAt: { type: string, format: date-time, nullable: true }
 *                       lastUsedAt: { type: string, format: date-time, nullable: true }
 *                       createdAt: { type: string, format: date-time, nullable: true }
 *                       active: { type: boolean }
 *                       rotatedFromId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *                       replacedByTokenId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Personal API tokens cannot manage API tokens
 */
router.get('/', async (req, res, next) => {
  try {
    const tokens = await UserApiTokenService.list(req.user.userId);
    res.json({ success: true, data: tokens });
  } catch (error) {
    next(error);
  }
});

/**
 * @openapi
 * /user/api-tokens:
 *   post:
 *     tags: [Auth]
 *     summary: Create a scoped, expiring personal API token
 *     description: >
 *       Token scopes: `read` allows GET/HEAD/OPTIONS; `write` allows mutating
 *       methods. Request both for read-write automation. Token management
 *       requires a login session JWT, not a personal API token.
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, maxLength: 100 }
 *               scopes:
 *                 type: array
 *                 items: { type: string, enum: [read, write] }
 *                 default: [read]
 *               expiresInDays: { type: integer, minimum: 1, maximum: 365, default: 30 }
 *     responses:
 *       201:
 *         description: Token created; raw token is returned once
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   required: [token, apiToken]
 *                   properties:
 *                     token: { type: string }
 *                     apiToken:
 *                       type: object
 *                       required: [id, name, prefix, scopes, expiresAt, revokedAt, lastUsedAt, createdAt, active, rotatedFromId, replacedByTokenId]
 *                       properties:
 *                         id: { $ref: '#/components/schemas/NumericId' }
 *                         name: { type: string }
 *                         prefix: { type: string }
 *                         scopes:
 *                           type: array
 *                           items: { type: string, enum: [read, write] }
 *                         expiresAt: { type: string, format: date-time, nullable: true }
 *                         revokedAt: { type: string, format: date-time, nullable: true }
 *                         lastUsedAt: { type: string, format: date-time, nullable: true }
 *                         createdAt: { type: string, format: date-time, nullable: true }
 *                         active: { type: boolean }
 *                         rotatedFromId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *                         replacedByTokenId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *       400:
 *         description: Validation error
 *       403:
 *         description: Personal API tokens cannot manage API tokens
 */
router.post('/', validate({ body: createApiTokenSchema }), async (req, res, next) => {
  try {
    const created = await UserApiTokenService.create(req.user.userId, req.body);
    res.status(201).json({ success: true, data: created });
  } catch (error) {
    next(error);
  }
});

/**
 * @openapi
 * /user/api-tokens/{tokenId}/rotate:
 *   post:
 *     tags: [Auth]
 *     summary: Rotate a personal API token
 *     description: >
 *       Atomically creates a replacement token with the same scopes and a
 *       renewed bounded expiry, then revokes the old token. The raw replacement
 *       token is returned once; the old token is unusable immediately. Only an
 *       active token owned by the signed-in user can be rotated. Requires a
 *       login session JWT, never a personal API token.
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: tokenId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               expiresInDays: { type: integer, minimum: 1, maximum: 365 }
 *     responses:
 *       201:
 *         description: Replacement token created and old token revoked
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   required: [token, apiToken, replacedToken]
 *                   properties:
 *                     token: { type: string }
 *                     apiToken:
 *                       type: object
 *                       required: [id, name, prefix, scopes, expiresAt, revokedAt, lastUsedAt, createdAt, active, rotatedFromId, replacedByTokenId]
 *                       properties:
 *                         id: { $ref: '#/components/schemas/NumericId' }
 *                         name: { type: string }
 *                         prefix: { type: string }
 *                         scopes:
 *                           type: array
 *                           items: { type: string, enum: [read, write] }
 *                         expiresAt: { type: string, format: date-time, nullable: true }
 *                         revokedAt: { type: string, format: date-time, nullable: true }
 *                         lastUsedAt: { type: string, format: date-time, nullable: true }
 *                         createdAt: { type: string, format: date-time, nullable: true }
 *                         active: { type: boolean }
 *                         rotatedFromId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *                         replacedByTokenId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *                     replacedToken:
 *                       type: object
 *                       required: [id, name, prefix, scopes, expiresAt, revokedAt, lastUsedAt, createdAt, active, rotatedFromId, replacedByTokenId]
 *                       properties:
 *                         id: { $ref: '#/components/schemas/NumericId' }
 *                         name: { type: string }
 *                         prefix: { type: string }
 *                         scopes:
 *                           type: array
 *                           items: { type: string, enum: [read, write] }
 *                         expiresAt: { type: string, format: date-time, nullable: true }
 *                         revokedAt: { type: string, format: date-time, nullable: true }
 *                         lastUsedAt: { type: string, format: date-time, nullable: true }
 *                         createdAt: { type: string, format: date-time, nullable: true }
 *                         active: { type: boolean }
 *                         rotatedFromId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *                         replacedByTokenId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *       400:
 *         description: Validation error
 *       403:
 *         description: Personal API tokens cannot manage API tokens
 *       404:
 *         description: Token not found or not owned by the caller
 *       409:
 *         description: Token was already revoked/rotated or has expired
 */
router.post(
  '/:tokenId/rotate',
  validate({ body: rotateApiTokenSchema }),
  async (req, res, next) => {
    try {
      const rotated = await UserApiTokenService.rotate(
        req.user.userId,
        req.params.tokenId,
        req.body
      );
      res.status(201).json({ success: true, data: rotated });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @openapi
 * /user/api-tokens/{tokenId}:
 *   delete:
 *     tags: [Auth]
 *     summary: Revoke a personal API token
 *     description: Idempotently revokes a token owned by the signed-in user.
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: tokenId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Token revoked
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   required: [id, name, prefix, scopes, expiresAt, revokedAt, lastUsedAt, createdAt, active, rotatedFromId, replacedByTokenId]
 *                   properties:
 *                     id: { $ref: '#/components/schemas/NumericId' }
 *                     name: { type: string }
 *                     prefix: { type: string }
 *                     scopes:
 *                       type: array
 *                       items: { type: string, enum: [read, write] }
 *                     expiresAt: { type: string, format: date-time, nullable: true }
 *                     revokedAt: { type: string, format: date-time, nullable: true }
 *                     lastUsedAt: { type: string, format: date-time, nullable: true }
 *                     createdAt: { type: string, format: date-time, nullable: true }
 *                     active: { type: boolean }
 *                     rotatedFromId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *                     replacedByTokenId: { $ref: '#/components/schemas/NumericId', nullable: true }
 *       404:
 *         description: Token not found
 */
router.delete('/:tokenId', async (req, res, next) => {
  try {
    const token = await UserApiTokenService.revoke(req.user.userId, req.params.tokenId);
    res.json({ success: true, data: token });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
