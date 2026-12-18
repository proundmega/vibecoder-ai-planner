const Joi = require('joi');
const { isValidGitRef } = require('./git');

const createProjectSchema = Joi.object({
  name: Joi.string().min(1).max(200).required().messages({
    'string.empty': 'Project name is required',
    'string.min': 'Project name must be at least 1 character',
    'string.max': 'Project name must not exceed 200 characters',
    'any.required': 'Project name is required',
  }),
  description: Joi.string().max(2000).allow('').optional().default(''),
});

const updateProjectSchema = Joi.object({
  name: Joi.string().min(1).max(200).required().messages({
    'string.empty': 'Project name is required',
    'string.min': 'Project name must be at least 1 character',
    'string.max': 'Project name must not exceed 200 characters',
    'any.required': 'Project name is required',
  }),
  description: Joi.string().max(2000).allow('').optional().default(''),
  // fg-36a: '' or null clears the override; omit to keep the current value.
  baseBranch: Joi.string().trim().max(200).allow('', null).optional()
    .custom((value, helpers) => (
      !value || isValidGitRef(value) ? value : helpers.error('any.invalid')
    ))
    .messages({ 'any.invalid': 'baseBranch must be a valid git branch name' }),
  // fg-36c: merge policy. Omitted keeps the current value.
  mergeMethod: Joi.string().lowercase().valid('squash', 'merge', 'rebase').optional(),
  mergeRequireChecks: Joi.boolean().optional(),
  mergeChecksRequired: Joi.array()
    .items(Joi.string().trim().min(1).max(200))
    .max(50)
    .unique()
    .optional(),
  // fg-36d1: post-merge verification policy. Omitted keeps the current value.
  postMergeVerify: Joi.boolean().optional(),
  postMergeVerifyTimeoutSeconds: Joi.number().integer().min(30).max(86400).optional(),
  postMergeVerifyRequiredChecks: Joi.array()
    .items(Joi.string().trim().min(1).max(200))
    .max(50)
    .unique()
    .optional(),
  // fg-114: opt-in deploy-preview environment. '' or null clears it.
  postMergeDeployEnvironment: Joi.string().trim().max(100)
    .pattern(/^[^\u0000-\u001f\u007f-\u009f]*$/)
    .allow('', null).optional(),
  // fg-115: opt-in smoke command. '' or null clears it.
  postMergeSmokeCommand: Joi.string().trim().max(500)
    .pattern(/^[^\u0000-\u001f\u007f-\u009f]*$/)
    .allow('', null).optional(),
  postMergeSmokeTimeoutSeconds: Joi.number().integer().min(30).max(86400).optional(),
  reviewGateMode: Joi.string().lowercase().valid('off', 'warn', 'enforce').optional(),
  reviewRequireDistinctSession: Joi.boolean().optional(),
  reviewRequireDistinctModel: Joi.boolean().optional(),
  reviewRequireAgentReviewer: Joi.boolean().optional(),
});

module.exports = { createProjectSchema, updateProjectSchema };
