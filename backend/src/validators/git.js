const Joi = require('joi');
const { PROVIDER_IDS } = require('../providers/git');

const provider = Joi.string().lowercase().valid(...PROVIDER_IDS);
const providerPathParam = provider.required();

// Path params stay strings, so require a canonical positive bigint instead of
// the numeric conversion `Joi.number()` would accept and then discard.
const idPathParam = Joi.string()
  .pattern(/^[1-9]\d{0,18}$/)
  .custom((value, helpers) => (
    BigInt(value) <= 9223372036854775807n ? value : helpers.error('any.invalid')
  ))
  .messages({
    'string.pattern.base': 'must be a positive integer id',
    'any.invalid': 'must be a positive integer id',
  });

const connectRepoSchema = Joi.object({
  provider: provider.default('github'),
  repoUrl: Joi.string().trim().min(1).max(2000).required().messages({
    'string.empty': 'repoUrl is required',
    'any.required': 'repoUrl is required',
  }),
  baseUrl: Joi.string().uri({ scheme: ['http', 'https'] }).max(2000).optional(),
  authMode: Joi.string().lowercase()
    .valid('app', 'pat', 'project_token', 'ssh', 'none').optional(),
  token: Joi.string().min(1).max(4096).optional(),
  accessToken: Joi.string().min(1).max(4096).optional(),
  sshKey: Joi.string().min(1).max(20000).optional(),
  defaultBranch: Joi.string().min(1).max(200).optional(),
  providerProjectId: Joi.string().max(200).optional(),
});

/**
 * Conservative `git check-ref-format --branch` subset for agent-supplied
 * branch names: reject what git refuses (control/space, ~^:?*[\, `..`, `@{`,
 * empty components, `.`-prefixed or `.lock` components, trailing `.`) while
 * allowing other printable characters such as +, % and @ that git accepts.
 * A leading `-` is also rejected so the value cannot be parsed as an option.
 */
const GIT_REF_FORBIDDEN = /[\s~^:?*\[\\\x00-\x1f\x7f]/;

function isValidGitRef(value) {
  if (value === '@') return false;
  if (GIT_REF_FORBIDDEN.test(value)) return false;
  if (value.includes('..') || value.includes('@{') || value.includes('//')) return false;
  if (value.startsWith('/') || value.endsWith('/') || value.endsWith('.')) return false;
  if (value.startsWith('-')) return false;
  return value.split('/')
    .every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

const branchName = Joi.string()
  .min(1)
  .max(200)
  .custom((value, helpers) => (isValidGitRef(value)
    ? value
    : helpers.error('any.invalid')))
  .messages({
    'any.invalid': 'must be a valid git branch name',
  });

const headSha = Joi.string()
  .pattern(/^[0-9a-f]{40}([0-9a-f]{24})?$/i)
  .messages({ 'string.pattern.base': 'must be a full commit SHA' });

const updateBranchSchema = Joi.object({
  provider: provider.optional(),
  expectedHeadSha: headSha.optional(),
});

// fg-36b2: a repo-relative conflicting path. Absolute paths, drive letters
// and `.`/`..` segments are rejected: the report is rendered into a fix
// request, so it must stay inside the repository.
const conflictPath = Joi.string().trim().min(1).max(400)
  .custom((value, helpers) => {
    if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
      return helpers.error('any.invalid');
    }
    const segments = value.split('/');
    if (segments.some((segment) => segment === '.' || segment === '..')) {
      return helpers.error('any.invalid');
    }
    return value;
  })
  .messages({
    'any.invalid': 'must be a repo-relative path without . or .. segments',
  });

const conflictReportSchema = Joi.object({
  provider: provider.optional(),
  headSha: headSha.optional(),
  files: Joi.array().items(conflictPath).min(1).max(100).required()
    .messages({ 'array.min': 'at least one conflicting file is required' }),
});

const reviewRequestSchema = Joi.object({
  provider: provider.optional(),
  description: Joi.string().max(10000).allow('').optional(),
  headBranch: branchName.optional(),
  baseBranch: branchName.optional(),
});

module.exports = {
  connectRepoSchema,
  reviewRequestSchema,
  updateBranchSchema,
  conflictReportSchema,
  idPathParam,
  providerPathParam,
  isValidGitRef,
};
