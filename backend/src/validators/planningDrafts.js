const Joi = require('joi');

const fileKeyPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const templatePattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/;

const generateDraftSchema = Joi.object({
  fileKey: Joi.string().trim().min(1).max(100).pattern(fileKeyPattern).required(),
  templateName: Joi.string().trim().max(100).pattern(templatePattern),
  guidance: Joi.string().trim().max(4000).allow(''),
}).unknown(false);

const applyDraftSchema = Joi.object({
  expectedVersion: Joi.number().integer().min(0).required(),
}).unknown(false);

module.exports = {
  fileKeyPattern,
  templatePattern,
  generateDraftSchema,
  applyDraftSchema,
};
