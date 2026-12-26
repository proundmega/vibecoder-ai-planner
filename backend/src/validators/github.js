const Joi = require('joi');

const connectRepoSchema = Joi.object({
  repoUrl: Joi.string().uri().required().messages({
    'string.uri': 'repoUrl must be a valid URI',
    'any.required': 'repoUrl is required',
  }),
  accessToken: Joi.string().min(1).optional(),
  branch: Joi.string().min(1).max(100).optional(),
  defaultBranch: Joi.string().min(1).max(100).optional(),
});

const createBranchSchema = Joi.object({
  ticketId: Joi.string().uuid().required().messages({
    'string.guid': 'ticketId must be a valid UUID',
    'any.required': 'ticketId is required',
  }),
  branchName: Joi.string().min(1).max(100).required().messages({
    'string.empty': 'branchName is required',
    'string.min': 'branchName must be at least 1 character',
    'string.max': 'branchName must not exceed 100 characters',
    'any.required': 'branchName is required',
  }),
});

const createPRSchema = Joi.object({
  ticketId: Joi.string().uuid().required().messages({
    'string.guid': 'ticketId must be a valid UUID',
    'any.required': 'ticketId is required',
  }),
  branchName: Joi.string().min(1).max(100).required().messages({
    'string.empty': 'branchName is required',
    'string.min': 'branchName must be at least 1 character',
    'string.max': 'branchName must not exceed 100 characters',
    'any.required': 'branchName is required',
  }),
  title: Joi.string().min(1).max(200).required().messages({
    'string.empty': 'title is required',
    'string.min': 'title must be at least 1 character',
    'string.max': 'title must not exceed 200 characters',
    'any.required': 'title is required',
  }),
  description: Joi.string().max(10000).allow('').optional(),
});

const installationSchema = Joi.object({
  installationId: Joi.number().integer().positive().required().messages({
    'number.base': 'installationId must be a number',
    'any.required': 'installationId is required',
  }),
  repoAllowlist: Joi.array()
    .items(Joi.string().pattern(/^([\w.-]+\/)?[\w.-]+$/))
    .max(100)
    .default([]),
});

const tokenRequestSchema = Joi.object({
  operation: Joi.string().max(64).optional(),
  repo: Joi.string().max(200).optional(),
  forceRefresh: Joi.boolean().default(false),
});

module.exports = {
  connectRepoSchema,
  createBranchSchema,
  createPRSchema,
  installationSchema,
  tokenRequestSchema,
};
