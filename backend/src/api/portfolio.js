const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const {
  overviewQuerySchema,
  attentionQuerySchema,
  attentionStreamQuerySchema,
  attentionStateQuerySchema,
  attentionStateMutationSchema,
  saveViewSchema,
} = require('../validators/portfolio');
const portfolioController = require('../controllers/portfolioController');

/**
 * @openapi
 * /portfolio/overview:
 *   get:
 *     tags: [Portfolio]
 *     summary: Permission-scoped health overview across visible projects
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *       - in: query
 *         name: cursor
 *         schema: { type: string, maxLength: 200 }
 *     responses:
 *       200:
 *         description: Visible project health overview with pagination
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Human user required
 */
router.get(
  '/overview',
  verifyToken,
  validate({ query: overviewQuerySchema }),
  portfolioController.getOverview
);

/**
 * @openapi
 * /portfolio/attention/stream:
 *   get:
 *     tags: [Portfolio]
 *     summary: Authenticated Server-Sent Events stream of permission-scoped attention updates
 *     description: >-
 *       Emits `retry`, `snapshot` and `attention` SSE events carrying curated
 *       attention items for the authenticated user's visible projects, plus
 *       heartbeat comments. Bounded per user and globally; no tokens or raw
 *       logs are included in events. Authentication uses the standard Bearer
 *       header (tokens are never placed in the stream URL).
 *     parameters:
 *       - in: query
 *         name: projectId
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: type
 *         schema: { type: string }
 *       - in: query
 *         name: severity
 *         schema: { type: string, enum: [critical, high, normal, info] }
 *       - in: query
 *         name: state
 *         schema: { type: string, enum: [active, unread, read, dismissed, all] }
 *     responses:
 *       200:
 *         description: text/event-stream of snapshot, attention and heartbeat frames
 *       400:
 *         description: Invalid filter bounds
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Project is not visible or human user required
 *       429:
 *         description: Too many open portfolio streams
 */
router.get(
  '/attention/stream',
  verifyToken,
  validate({ query: attentionStreamQuerySchema }),
  portfolioController.streamAttention
);

/**
 * @openapi
 * /portfolio/attention/state:
 *   get:
 *     tags: [Portfolio]
 *     summary: List the current user's attention presentation state rows
 *     parameters:
 *       - in: query
 *         name: projectId
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: Bounded per-user attention state rows
 *       400:
 *         description: Invalid project id
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Project is not visible or human user required
 *   put:
 *     tags: [Portfolio]
 *     summary: Idempotently set unread, read or dismissed state for one attention item
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [itemId, projectId, state]
 *             properties:
 *               itemId: { type: string, maxLength: 200 }
 *               projectId: { type: integer, minimum: 1 }
 *               state: { type: string, enum: [unread, read, dismissed] }
 *     responses:
 *       200:
 *         description: Updated presentation state
 *       400:
 *         description: Invalid state mutation
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Project is not visible or human user required
 */
router.get(
  '/attention/state',
  verifyToken,
  validate({ query: attentionStateQuerySchema }),
  portfolioController.getAttentionState
);

router.put(
  '/attention/state',
  verifyToken,
  validate({ body: attentionStateMutationSchema }),
  portfolioController.setAttentionState
);

/**
 * @openapi
 * /portfolio/attention:
 *   get:
 *     tags: [Portfolio]
 *     summary: Permission-scoped unified attention feed across visible projects
 *     parameters:
 *       - in: query
 *         name: projectId
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: type
 *         schema: { type: string }
 *       - in: query
 *         name: severity
 *         schema: { type: string, enum: [critical, high, normal, info] }
 *       - in: query
 *         name: state
 *         schema: { type: string, enum: [active, unread, read, dismissed, all] }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *       - in: query
 *         name: cursor
 *         schema: { type: string, maxLength: 200 }
 *     responses:
 *       200:
 *         description: Ranked attention items with pagination and per-user state
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Project is not visible or human user required
 */
router.get(
  '/attention',
  verifyToken,
  validate({ query: attentionQuerySchema }),
  portfolioController.getAttention
);

/**
 * @openapi
 * /portfolio/views:
 *   get:
 *     tags: [Portfolio]
 *     summary: List the current user's bounded saved attention views
 *     responses:
 *       200:
 *         description: Saved views owned by the authenticated user
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Human user required
 *   put:
 *     tags: [Portfolio]
 *     summary: Idempotently save or replace a named attention view for the current user
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, filters]
 *             properties:
 *               name: { type: string, maxLength: 60 }
 *               filters:
 *                 type: object
 *                 properties:
 *                   projectId: { type: integer, minimum: 1, nullable: true }
 *                   type: { type: string, nullable: true }
 *                   severity: { type: string, nullable: true }
 *                   state: { type: string, enum: [active, unread, read, dismissed, all] }
 *     responses:
 *       200:
 *         description: Saved view
 *       400:
 *         description: Invalid name or filters
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Project is not visible or human user required
 *       409:
 *         description: Saved view limit reached
 */
router.get(
  '/views',
  verifyToken,
  portfolioController.listViews
);

router.put(
  '/views',
  verifyToken,
  validate({ body: saveViewSchema }),
  portfolioController.saveView
);

/**
 * @openapi
 * /portfolio/views/{id}:
 *   delete:
 *     tags: [Portfolio]
 *     summary: Delete one saved attention view owned by the current user
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Deleted flag for the idempotent delete
 *       400:
 *         description: Invalid view id
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Human user required
 */
router.delete(
  '/views/:id',
  verifyToken,
  portfolioController.deleteView
);

module.exports = router;
