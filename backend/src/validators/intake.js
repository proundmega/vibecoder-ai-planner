const Joi = require('joi');
const { isValidGitRef } = require('./git');

const templatePattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/;

const constraintsSchema = Joi.object({
  maxItems: Joi.number().integer().min(1).max(50),
  defaultTemplate: Joi.string().trim().max(100).pattern(templatePattern),
  baseBranch: Joi.string().trim().max(200).allow('', null)
    .custom((value, helpers) => (
      !value || isValidGitRef(value) ? value : helpers.error('any.invalid')
    ))
    .messages({ 'any.invalid': 'baseBranch must be a valid git branch name' }),
  budgetCapUsd: Joi.number().min(0).max(1000),
  modelId: Joi.number().integer().min(1),
  credentialId: Joi.number().integer().min(1),
}).unknown(false);

const intakeItemSchema = Joi.object({
  title: Joi.string().trim().min(1).max(200).required(),
  description: Joi.string().trim().min(1).max(2000).required(),
  acceptanceCriteria: Joi.array()
    .items(Joi.string().trim().min(1).max(500))
    .min(1)
    .max(10)
    .required(),
  priority: Joi.string().valid('low', 'medium', 'high', 'critical', 'urgent').required(),
  estimate: Joi.number().integer().min(1).max(100).required(),
  risk: Joi.string().valid('low', 'medium', 'high', 'critical').required(),
  rationale: Joi.string().trim().min(1).max(1000).required(),
  dependsOn: Joi.array()
    .items(Joi.number().integer().min(0).max(49))
    .max(50)
    .unique()
    .required(),
  template: Joi.string().trim().max(100).pattern(templatePattern),
}).unknown(false);

const createProposalSchema = Joi.object({
  idea: Joi.string().trim().min(1).max(10000).required(),
  constraints: constraintsSchema.optional().default({}),
}).unknown(false);

const updateDraftSchema = Joi.object({
  expectedRevision: Joi.number().integer().min(0).required(),
  items: Joi.array().items(intakeItemSchema).min(1).max(50),
  constraints: constraintsSchema,
}).unknown(false).or('items', 'constraints');

const approveProposalSchema = Joi.object({
  expectedRevision: Joi.number().integer().min(0).required(),
}).unknown(false);

const rejectProposalSchema = Joi.object({
  expectedRevision: Joi.number().integer().min(0).required(),
  reason: Joi.string().trim().min(1).max(1000).required(),
}).unknown(false);

const proposalListQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).optional().default(20),
});

const refineProposalSchema = Joi.object({
  expectedRevision: Joi.number().integer().min(0).required(),
  feedback: Joi.string().trim().min(1).max(4000).required(),
}).unknown(false);

const refinementListQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).optional().default(20),
});

const applyRefinementSchema = Joi.object({
  expectedRevision: Joi.number().integer().min(0).required(),
}).unknown(false);

module.exports = {
  constraintsSchema,
  intakeItemSchema,
  createProposalSchema,
  updateDraftSchema,
  approveProposalSchema,
  rejectProposalSchema,
  proposalListQuerySchema,
  refineProposalSchema,
  refinementListQuerySchema,
  applyRefinementSchema,
};
