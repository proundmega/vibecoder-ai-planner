const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth');
const { validate, validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const {
  createProposalSchema,
  updateDraftSchema,
  approveProposalSchema,
  rejectProposalSchema,
  proposalListQuerySchema,
} = require('../validators/intake');
const projectIntakeController = require('../controllers/projectIntakeController');

/**
 * @openapi
 * /projects/{projectId}/intake/proposals:
 *   post:
 *     tags: [Projects]
 *     summary: Generate a bounded draft roadmap proposal from an idea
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
 *             required: [idea]
 *             properties:
 *               idea: { type: string, maxLength: 10000 }
 *               constraints:
 *                 type: object
 *                 properties:
 *                   maxItems: { type: integer, minimum: 1, maximum: 50 }
 *                   defaultTemplate: { type: string, maxLength: 100 }
 *                   baseBranch: { type: string, maxLength: 200 }
 *                   budgetCapUsd: { type: number, minimum: 0, maximum: 1000 }
 *                   modelId: { type: integer, minimum: 1 }
 *                   credentialId: { type: integer, minimum: 1 }
 *     responses:
 *       201:
 *         description: Proposal record (draft or failed generation; never creates tickets)
 *       400:
 *         description: Invalid input
 *       403:
 *         description: Project admin required
 */
router.post(
  '/projects/:projectId/intake/proposals',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ body: createProposalSchema }),
  projectIntakeController.createProposal
);

/**
 * @openapi
 * /projects/{projectId}/intake/proposals:
 *   get:
 *     tags: [Projects]
 *     summary: List recent intake proposals for a project
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
 *     responses:
 *       200:
 *         description: Recent bounded proposal records
 *       403:
 *         description: Project membership required
 */
router.get(
  '/projects/:projectId/intake/proposals',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ query: proposalListQuerySchema }),
  projectIntakeController.listProposals
);

/**
 * @openapi
 * /projects/{projectId}/intake/proposals/{proposalId}:
 *   get:
 *     tags: [Projects]
 *     summary: Fetch an intake proposal with its draft items
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: proposalId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Proposal record
 *       403:
 *         description: Project membership required
 *       404:
 *         description: Proposal not found
 */
router.get(
  '/projects/:projectId/intake/proposals/:proposalId',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    proposalId: pathParams.proposalId,
  }),
  projectIntakeController.getProposal
);

/**
 * @openapi
 * /projects/{projectId}/intake/proposals/{proposalId}:
 *   patch:
 *     tags: [Projects]
 *     summary: Edit draft proposal items or constraints with revision check
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: proposalId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [expectedRevision]
 *             properties:
 *               expectedRevision: { type: integer, minimum: 0 }
 *               items: { type: array, maxItems: 50 }
 *               constraints: { type: object }
 *     responses:
 *       200:
 *         description: Updated draft proposal
 *       400:
 *         description: Invalid draft
 *       403:
 *         description: Project admin required
 *       404:
 *         description: Proposal not found
 *       409:
 *         description: Stale revision or immutable proposal
 */
router.patch(
  '/projects/:projectId/intake/proposals/:proposalId',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    proposalId: pathParams.proposalId,
  }),
  validate({ body: updateDraftSchema }),
  projectIntakeController.updateDraft
);

/**
 * @openapi
 * /projects/{projectId}/intake/proposals/{proposalId}/approve:
 *   post:
 *     tags: [Projects]
 *     summary: Approve a draft proposal and atomically create its tickets
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: proposalId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [expectedRevision]
 *             properties:
 *               expectedRevision: { type: integer, minimum: 0 }
 *     responses:
 *       200:
 *         description: Approved proposal with created ticket links (idempotent replay)
 *       400:
 *         description: Invalid approval request
 *       403:
 *         description: Project admin required
 *       404:
 *         description: Proposal not found
 *       409:
 *         description: Stale revision or proposal not draft
 */
router.post(
  '/projects/:projectId/intake/proposals/:proposalId/approve',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    proposalId: pathParams.proposalId,
  }),
  validate({ body: approveProposalSchema }),
  projectIntakeController.approveProposal
);

/**
 * @openapi
 * /projects/{projectId}/intake/proposals/{proposalId}/reject:
 *   post:
 *     tags: [Projects]
 *     summary: Reject a draft proposal with a recorded reason
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: proposalId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [expectedRevision, reason]
 *             properties:
 *               expectedRevision: { type: integer, minimum: 0 }
 *               reason: { type: string, maxLength: 1000 }
 *     responses:
 *       200:
 *         description: Rejected proposal record
 *       400:
 *         description: Invalid rejection request
 *       403:
 *         description: Project admin required
 *       404:
 *         description: Proposal not found
 *       409:
 *         description: Stale revision or immutable proposal
 */
router.post(
  '/projects/:projectId/intake/proposals/:proposalId/reject',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    proposalId: pathParams.proposalId,
  }),
  validate({ body: rejectProposalSchema }),
  projectIntakeController.rejectProposal
);

module.exports = router;
