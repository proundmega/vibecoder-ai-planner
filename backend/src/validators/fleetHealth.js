const Joi = require('joi');

const positiveId = Joi.alternatives()
  .try(Joi.number().integer().positive(), Joi.string().pattern(/^\d+$/))
  .required();

const fleetHealthQuerySchema = Joi.object({
  projectId: Joi.alternatives()
    .try(Joi.number().integer().positive(), Joi.string().pattern(/^\d+$/))
    .optional(),
  nodeId: Joi.alternatives()
    .try(Joi.number().integer().positive(), Joi.string().pattern(/^\d+$/))
    .optional(),
  runtimeId: Joi.alternatives()
    .try(Joi.number().integer().positive(), Joi.string().pattern(/^\d+$/))
    .optional(),
  severity: Joi.string().valid('warning', 'critical').optional(),
  kind: Joi.string()
    .valid('node_down', 'runtime_crash_loop', 'model_verification_failure')
    .optional(),
  limit: Joi.number().integer().min(1).max(200).optional(),
});

const forceCleanRestartSchema = Joi.object({
  reason: Joi.string().trim().min(3).max(500).required(),
  confirm: Joi.boolean().strict().valid(true).required(),
  idempotencyKey: Joi.string()
    .trim()
    .min(8)
    .max(128)
    .pattern(/^[A-Za-z0-9._:-]+$/)
    .required(),
});

module.exports = {
  positiveId,
  fleetHealthQuerySchema,
  forceCleanRestartSchema,
};
