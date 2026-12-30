const Joi = require('joi');

/**
 * fg-138: reviewer attempt payloads. The store still validates every value;
 * these schemas reject malformed requests before a transaction starts.
 */

const SHA = /^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/;

const attemptStartSchema = Joi.object({
  reviewedSha: Joi.string().pattern(SHA).required(),
  round: Joi.number().integer().min(0).optional(),
  provider: Joi.string().max(255).optional().allow(null, ''),
  model: Joi.string().max(255).optional().allow(null, ''),
  reviewPass: Joi.string().valid('primary', 'second').optional(),
  parentAttemptId: Joi.string().uuid().optional().allow(null),
  triggerReason: Joi.string().max(255).optional().allow(null, ''),
  promptVersion: Joi.string().max(64).optional().allow(null, ''),
  sessionId: Joi.string().trim().max(255).optional().allow(null, ''),
});

const findingSchema = Joi.object({
  findingKey: Joi.string().max(255).required(),
  severity: Joi.string().valid('critical', 'warning', 'info').required(),
  file: Joi.string().max(1024).optional().allow(null, ''),
  line: Joi.number().integer().min(1).optional().allow(null),
  message: Joi.string().max(4096).required(),
  suggestion: Joi.string().max(4096).optional().allow(null, ''),
});

const attemptCompleteSchema = Joi.object({
  verdict: Joi.string().valid('approve', 'request_changes', 'comment').required(),
  verification: Joi.any().optional().allow(null),
  findings: Joi.array().items(findingSchema).optional(),
  githubReviewId: Joi.number().integer().positive().optional().allow(null),
  tokensIn: Joi.number().integer().min(0).optional().allow(null),
  tokensOut: Joi.number().integer().min(0).optional().allow(null),
  durationMs: Joi.number().integer().min(0).optional().allow(null),
});

const attemptFailSchema = Joi.object({
  reason: Joi.string().max(2000).required(),
});

const secondReviewDecisionSchema = Joi.object({
  parentAttemptId: Joi.string().uuid().required(),
  files: Joi.array().items(Joi.string().max(1024)).max(500).default([]),
  disagreement: Joi.boolean().optional(),
});

const secondReviewProviderConfigSchema = Joi.object({
  parentAttemptId: Joi.string().uuid().required(),
});

const passEventSchema = Joi.object({
  attemptId: Joi.string().uuid().optional().allow(null),
  parentAttemptId: Joi.string().uuid().optional().allow(null),
  reviewedSha: Joi.string().pattern(SHA).required(),
  reviewPass: Joi.string().valid('primary', 'second').optional(),
  event: Joi.string().valid(
    'selected', 'skipped', 'started', 'completed', 'failed', 'aggregated', 'escalated',
    'finalized'
  ).required(),
  reason: Joi.string().max(255).optional().allow(null, ''),
  mode: Joi.string().valid('off', 'advisory', 'blocking').optional().allow(null),
  trigger: Joi.string().valid('always', 'high_risk', 'disagreement', 'off')
    .optional().allow(null),
  provider: Joi.string().max(255).optional().allow(null, ''),
  model: Joi.string().max(255).optional().allow(null, ''),
  independent: Joi.boolean().optional().allow(null),
  promptVersion: Joi.string().max(64).optional().allow(null, ''),
  detail: Joi.object().optional().allow(null),
});

module.exports = {
  attemptStartSchema,
  attemptCompleteSchema,
  attemptFailSchema,
  secondReviewDecisionSchema,
  secondReviewProviderConfigSchema,
  passEventSchema,
};
