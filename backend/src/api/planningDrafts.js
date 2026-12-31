const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth');
const { validate, validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const {
  generateDraftSchema,
  applyDraftSchema,
} = require('../validators/planningDrafts');
const planningDraftController = require('../controllers/planningDraftController');

/**
 * @openapi
 * /tickets/{ticketId}/planning/drafts:
 *   post:
 *     tags: [Planning]
 *     summary: Generate a bounded AI planning-document draft for preview (never writes planning files)
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [fileKey]
 *             properties:
 *               fileKey: { type: string, maxLength: 100 }
 *               templateName: { type: string, maxLength: 100 }
 *               guidance: { type: string, maxLength: 4000 }
 *     responses:
 *       201:
 *         description: Draft preview with diff and provenance; planning files untouched
 *       400:
 *         description: Invalid input
 *       403:
 *         description: Project membership required
 *       404:
 *         description: Ticket or template file not found
 *       409:
 *         description: Drafting disabled or provider policy/budget denial
 *       502:
 *         description: Planning provider error or invalid model output
 *       504:
 *         description: Planning provider request timed out
 */
router.post(
  '/tickets/:ticketId/planning/drafts',
  verifyToken,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: generateDraftSchema }),
  planningDraftController.generate
);

/**
 * @openapi
 * /tickets/{ticketId}/planning/drafts/{draftId}:
 *   get:
 *     tags: [Planning]
 *     summary: Fetch a stored planning draft for preview
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *       - in: path
 *         name: draftId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Planning draft preview
 *       403:
 *         description: Project membership required
 *       404:
 *         description: Draft not found
 */
router.get(
  '/tickets/:ticketId/planning/drafts/:draftId',
  verifyToken,
  validatePathParams({
    ticketId: pathParams.ticketId,
    draftId: pathParams.draftId,
  }),
  planningDraftController.get
);

/**
 * @openapi
 * /tickets/{ticketId}/planning/drafts/{draftId}/apply:
 *   post:
 *     tags: [Planning]
 *     summary: Explicitly save a planning draft as the next planning file version
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *       - in: path
 *         name: draftId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [expectedVersion]
 *             properties:
 *               expectedVersion: { type: integer, minimum: 0 }
 *     responses:
 *       200:
 *         description: Draft applied with the new planning file version
 *       400:
 *         description: Invalid input
 *       403:
 *         description: Project membership required
 *       404:
 *         description: Draft not found
 *       409:
 *         description: Stale draft, drafting disabled or draft not applicable
 */
router.post(
  '/tickets/:ticketId/planning/drafts/:draftId/apply',
  verifyToken,
  validatePathParams({
    ticketId: pathParams.ticketId,
    draftId: pathParams.draftId,
  }),
  validate({ body: applyDraftSchema }),
  planningDraftController.apply
);

/**
 * @openapi
 * /tickets/{ticketId}/planning/drafts/{draftId}/discard:
 *   post:
 *     tags: [Planning]
 *     summary: Discard a planning draft without writing planning files
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *       - in: path
 *         name: draftId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Discarded draft
 *       403:
 *         description: Project membership required
 *       404:
 *         description: Draft not found
 *       409:
 *         description: Draft was already applied
 */
router.post(
  '/tickets/:ticketId/planning/drafts/:draftId/discard',
  verifyToken,
  validatePathParams({
    ticketId: pathParams.ticketId,
    draftId: pathParams.draftId,
  }),
  planningDraftController.discard
);

module.exports = router;
