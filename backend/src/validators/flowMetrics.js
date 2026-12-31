const Joi = require('joi');

const flowQuerySchema = Joi.object({
  projectId: Joi.number().integer().positive().optional(),
  window: Joi.string().valid('24h', '7d', '30d', '90d').optional(),
});

module.exports = { flowQuerySchema };
