const Joi = require('joi');

/**
 * fg-52 core: autonomy policy, spec review, assessment and decision payloads.
 */

// D10 defers per-project thresholds/gates/quotas. Slice 1 accepts only the
// tier, kill switch and additive deny paths; the rest keep platform defaults.
const policySchema = Joi.object({
  mode: Joi.string().valid('off', 'auto_approve', 'shadow', 'auto_merge_low_risk').optional(),
  additionalDenyPaths: Joi.array().items(Joi.string().max(1024)).max(1000).optional(),
  killSwitch: Joi.boolean().optional(),
  reason: Joi.string().max(500).optional().allow(null, ''),
});

const globalControlSchema = Joi.object({
  killSwitch: Joi.boolean().optional(),
  rolloutStage: Joi.string().valid('off', 'auto_approve', 'low_risk').optional(),
  reason: Joi.string().max(500).optional().allow(null, ''),
}).or('killSwitch', 'rolloutStage');

const canaryProjectSchema = Joi.object({
  enabled: Joi.boolean().required(),
  reason: Joi.string().max(500).optional().allow(null, ''),
});

const canaryEvidenceSchema = Joi.object({
  projectId: Joi.number().integer().positive().optional().allow(null),
  kind: Joi.string().valid('shadow_smoke', 'calibration', 'security_review').required(),
  evidence: Joi.object().required(),
  expiresAt: Joi.date().iso().required(),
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

// The gate derives paths/diff/CI/test evidence from the provider; the caller
// cannot supply or hide it.
const decisionSchema = Joi.object({});

const vetoSchema = Joi.object({
  reason: Joi.string().max(500).optional().allow(null, ''),
});

module.exports = {
  policySchema,
  globalControlSchema,
  canaryProjectSchema,
  canaryEvidenceSchema,
  specReviewSchema,
  assessmentSchema,
  decisionSchema,
  vetoSchema,
};
