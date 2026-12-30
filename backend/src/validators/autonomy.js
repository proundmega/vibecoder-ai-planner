const Joi = require('joi');

/**
 * fg-52 core: autonomy policy, spec review, assessment and decision payloads.
 */

// fg-163 (fg-52 D10): per-project thresholds, quotas and additive gates are
// project-scoped, bounded, audited and additive to the fixed platform baseline.
const policySchema = Joi.object({
  mode: Joi.string().valid('off', 'auto_approve', 'shadow', 'auto_merge_low_risk').optional(),
  maxEffort: Joi.number().integer().min(0).max(100).optional(),
  maxRisk: Joi.number().integer().min(0).max(100).optional(),
  minConfidence: Joi.number().min(0).max(1).optional(),
  additionalDenyPaths: Joi.array().items(Joi.string().max(1024)).max(1000).optional(),
  additionalRequiredGates: Joi.array()
    .items(Joi.string().trim().min(1).max(200))
    .max(100)
    .optional(),
  maxReviewRounds: Joi.number().integer().min(0).max(20).optional(),
  maxAutoMergesPerDay: Joi.number().integer().min(0).max(1000).optional(),
  requireTests: Joi.boolean().optional(),
  maxFiles: Joi.number().integer().min(1).max(1000).optional(),
  maxChangedLines: Joi.number().integer().min(1).max(100000).optional(),
  killSwitch: Joi.boolean().optional(),
  policyTemplate: Joi.string().valid('conservative', 'standard', 'high_throughput').optional(),
  templateEnabled: Joi.boolean().optional(),
  sampleRate: Joi.number().min(0).max(100).optional().allow(null),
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

const cohortSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  stage: Joi.string().valid('off', 'auto_approve', 'low_risk').required(),
  percentage: Joi.number().min(0).max(100).optional(),
  rolloutEpoch: Joi.number().integer().min(1).optional(),
  position: Joi.number().integer().min(0).max(100000).optional(),
  active: Joi.boolean().optional(),
  projectIds: Joi.array().items(Joi.number().integer().positive()).max(1000).optional(),
  reason: Joi.string().max(500).optional().allow(null, ''),
});

const pauseSchema = Joi.object({
  scope: Joi.string().valid('global', 'cohort', 'project').required(),
  projectId: Joi.number().integer().positive().optional().allow(null),
  cohortId: Joi.string().uuid().optional().allow(null),
  triggerCode: Joi.string().max(64).optional().allow(null, ''),
  reason: Joi.string().trim().min(1).max(1000).required(),
});

const resumePauseSchema = Joi.object({
  reason: Joi.string().max(1000).optional().allow(null, ''),
});

const sampleRespondSchema = Joi.object({
  action: Joi.string().valid('confirm', 'veto').required(),
  rationale: Joi.string().trim().min(1).max(2000).required(),
});

const sampleListQuerySchema = Joi.object({
  status: Joi.string().valid('pending', 'confirmed', 'vetoed', 'expired').optional(),
  limit: Joi.number().integer().min(1).max(200).optional(),
});

const metricsQuerySchema = Joi.object({
  from: Joi.date().iso().optional(),
  to: Joi.date().iso().optional(),
  tier: Joi.string().valid('low', 'medium', 'high', 'critical').optional(),
  template: Joi.string().valid('conservative', 'standard', 'high_throughput').optional(),
  model: Joi.string().max(120).optional(),
});

const rolloutEvaluateSchema = Joi.object({
  projectId: Joi.number().integer().positive().optional(),
  limit: Joi.number().integer().min(1).max(500).optional(),
  recordPause: Joi.boolean().optional(),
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
  cohortSchema,
  pauseSchema,
  resumePauseSchema,
  sampleRespondSchema,
  sampleListQuerySchema,
  metricsQuerySchema,
  rolloutEvaluateSchema,
};
