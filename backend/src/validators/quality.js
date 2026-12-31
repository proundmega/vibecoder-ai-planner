const Joi = require('joi');

/**
 * fg-171 quality trends query schema. Bounded date range, pagination limit and
 * optional QA profile filter; fail-closed on malformed input.
 */
const qualityTrendsQuerySchema = Joi.object({
  from: Joi.date().iso().optional(),
  to: Joi.date().iso().optional(),
  days: Joi.number().integer().min(1).max(366).default(30),
  limit: Joi.number().integer().min(1).max(100).default(50),
  profileId: Joi.string().uuid().optional(),
});

module.exports = {
  qualityTrendsQuerySchema,
};
