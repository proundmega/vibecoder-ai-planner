const express = require('express');
const Joi = require('joi');
const router = express.Router();
const { verifyToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const portfolioController = require('../controllers/portfolioController');

const overviewQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).optional(),
  cursor: Joi.string().max(200).optional(),
});

const attentionQuerySchema = Joi.object({
  projectId: Joi.number().integer().min(1).optional(),
  type: Joi.string().valid(
    'approval_pending',
    'question_pending',
    'ticket_blocked',
    'ticket_stale',
    'ci_failure',
    'check_failure',
    'merge_queue_failed',
    'merge_conflict',
    'external_merge_reconciled',
    'run_stale',
    'run_error',
    'budget_alert',
    'kill_switch',
    'canary_not_ready'
  ).optional(),
  severity: Joi.string().valid('critical', 'high', 'normal', 'info').optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  cursor: Joi.string().max(200).optional(),
});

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
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *       - in: query
 *         name: cursor
 *         schema: { type: string, maxLength: 200 }
 *     responses:
 *       200:
 *         description: Ranked attention items with pagination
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

module.exports = router;
