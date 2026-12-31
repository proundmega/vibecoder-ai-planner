const Joi = require('joi');

const createApiTokenSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required().messages({
    'string.empty': 'name is required',
    'any.required': 'name is required',
  }),
  scopes: Joi.array()
    .items(Joi.string().valid('read', 'write'))
    .min(1)
    .unique()
    .default(['read']),
  expiresInDays: Joi.number().integer().min(1).max(365).optional(),
}).unknown(false);

const rotateApiTokenSchema = Joi.object({
  expiresInDays: Joi.number().integer().min(1).max(365).optional(),
}).unknown(false).default({});

module.exports = { createApiTokenSchema, rotateApiTokenSchema };
