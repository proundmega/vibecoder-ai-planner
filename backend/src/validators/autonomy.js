const Joi = require('joi');

/**
 * fg-52 core: autonomy policy, spec review, assessment and decision payloads.
 */

const policySchema = Joi.object({
  mode: Joi.string().valid('off', 'auto_approve', 'shadow', 'auto_merge_low_risk').optional(),
  maxEffort: Joi.number().integer().min(0).max(100).optional(),
  maxRisk: Joi.number().integer().min(0).max(100).optional(),
  minConfidence: Joi.number().min(0).max(1).optional(),
  additionalDenyPaths: Joi.array().items(Joi.string().max(1024)).max(1000).optional(),
  additionalRequiredGates: Joi.array().items(Joi.string().max(255)).max(50).optional(),
  maxReviewRounds: Joi.number().integer().min(0).max(20).optional(),
  maxAutoMergesPerDay: Joi.number().integer().min(0).max(1000).optional(),
  requireTests: Joi.boolean().optional(),
  maxFiles: Joi.number().integer().min(1).max(1000).optional(),
  maxChangedLines: Joi.number().integer().min(1).max(100000).optional(),
  killSwitch: Joi.boolean().optional(),
  reason: Joi.string().max(500).optional().allow(null, ''),
});

const globalControlSchema = Joi.object({
  killSwitch: Joi.boolean().required(),
  reason: Joi.string().max(500).optional().allow(null, ''),
});

const specReviewSchema = Joi.object({
  verdict: Joi.string().valid('approve', 'request_changes').required(),
  specRevision: Joi.string().max(128).optional().allow(null, ''),
  round: Joi.number().integer().min(0).optional(),
  reviewerAgent: Joi.string().max(255).optional().allow(null, ''),
  reviewerModel: Joi.string().max(255).optional().allow(null, ''),
  findings: Joi.array().items(Joi.object({
    severity: Joi.string().valid('blocking', 'warning', 'info').optional(),
    section: Joi.string().max(120).optional().allow(null, ''),
    message: Joi.string().max(4000).required(),
    suggestion: Joi.string().max(4000).optional().allow(null, ''),
  })).max(200).optional(),
});

const assessmentSchema = Joi.object({
  effort: Joi.number().integer().min(0).max(100).required(),
  risk: Joi.number().integer().min(0).max(100).required(),
  confidence: Joi.number().min(0).max(1).required(),
  band: Joi.string().valid('low', 'medium', 'high').optional(),
  specRevision: Joi.string().max(128).optional().allow(null, ''),
  signals: Joi.object().optional().allow(null),
  missingInfo: Joi.array().items(Joi.string().max(2000)).max(100).optional(),
  rationale: Joi.string().max(8000).required(),
  estimatorAgent: Joi.string().max(255).optional().allow(null, ''),
  estimatorModel: Joi.string().max(255).optional().allow(null, ''),
});

const decisionSchema = Joi.object({
  paths: Joi.array().items(Joi.string().max(1024)).max(1000).optional(),
  changedFiles: Joi.number().integer().min(0).optional(),
  changedLines: Joi.number().integer().min(0).optional(),
  ciGreen: Joi.boolean().optional(),
  testsChanged: Joi.boolean().optional(),
});

const vetoSchema = Joi.object({
  reason: Joi.string().max(500).optional().allow(null, ''),
});

module.exports = {
  policySchema,
  globalControlSchema,
  specReviewSchema,
  assessmentSchema,
  decisionSchema,
  vetoSchema,
};
