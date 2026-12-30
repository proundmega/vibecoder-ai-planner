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

// fg-36c1: a human merge pins the approved head and may select the method.
const mergeReviewSchema = Joi.object({
  provider: provider.optional(),
  method: Joi.string().lowercase().valid('squash', 'merge', 'rebase').optional(),
  expectedHeadSha: headSha.optional(),
  priority: Joi.number().integer().min(-1000).max(1000).optional(),
});

const mergeVerifySchema = Joi.object({
  provider: provider.optional(),
});

const rollbackSchema = Joi.object({
  incidentId: Joi.string().guid({ version: ['uuidv4', 'uuidv5'] }).optional(),
  expectedMergeCommitSha: headSha.optional(),
  reason: Joi.string().trim().max(1000).allow('').optional(),
});

const mergeVerifyProcessSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).optional(),
}).unknown(true);

const mergeQueueQuerySchema = Joi.object({
  provider: provider.optional(),
  status: Joi.string().lowercase()
    .valid('queued', 'merging', 'merged', 'failed', 'cancelled')
    .optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
}).unknown(true);

const queueIdPathParam = Joi.string()
  .pattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  .messages({ 'string.pattern.base': 'must be a merge queue id' });

// fg-36b2: a repo-relative conflicting path. The report is rendered into a
// fix request, so it must stay inside the repository and cannot smuggle
// instructions: normalise separators first (the classifier does the same),
// then reject absolute/UNC paths, drive letters, `.`/`..`/empty segments and
// control characters (a newline would start a new prompt line).
const conflictPath = Joi.string().trim().min(1).max(400)
  .custom((value, helpers) => {
    const normalized = value.replace(/\\/g, '/');
    // C0/C1 controls, the Unicode line/paragraph separators, and the bidi
    // embedding/override/isolate controls. Any of them can hide a path
    // boundary or start a new line in the fixer prompt.
    if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(normalized)) {
      return helpers.error('any.invalid');
    }
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
      return helpers.error('any.invalid');
    }
    const segments = normalized.split('/');
    if (segments.some((segment) => (
      segment === '' || segment === '.' || segment === '..'))) {
      return helpers.error('any.invalid');
    }
    return normalized;
  })
  .messages({
    'any.invalid': 'must be a repo-relative path without . or .. segments',
  });

const conflictReportSchema = Joi.object({
  provider: provider.optional(),
  headSha: headSha.optional(),
  attemptId: Joi.string()
    .pattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    .messages({ 'string.pattern.base': 'must be a review attempt id' })
    .optional(),
  files: Joi.array().items(conflictPath).min(1).max(100).required()
    .messages({ 'array.min': 'at least one conflicting file is required' }),
});

const reviewRequestSchema = Joi.object({
  provider: provider.optional(),
  description: Joi.string().max(10000).allow('').optional(),
  headBranch: branchName.optional(),
  baseBranch: branchName.optional(),
});

const reviewReportSchema = Joi.object({
  provider: provider.optional(),
  headSha: headSha.required(),
  marker: Joi.string().trim().min(1).max(200)
    .pattern(/^<!-- vibecode-qa:[^<>]+ -->$/)
    .required(),
  body: Joi.string().min(1).max(70000).required(),
}).custom((value, helpers) => (
  value.body.startsWith(value.marker) ? value : helpers.error('any.invalid')
)).messages({
  'any.invalid': 'body must start with marker',
});

// fg-65: delivery audit page. `before` is an exclusive id cursor, so it
// reuses the path-id schema: canonical positive bigint bounded to the
// BIGSERIAL maximum, rejected as 400 before PostgreSQL can raise a cast error.
const webhookDeliveriesSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  before: idPathParam.optional(),
  // fg-70: additive filters. `outcome` mirrors the table constraint; `event`
  // stays a bounded string because raw header events (e.g. `push`) are stored.
  outcome: Joi.string().valid('received', 'applied', 'ignored', 'failed').optional(),
  event: Joi.string().trim().max(128).optional(),
  ticketId: idPathParam.optional(),
});

module.exports = {
  connectRepoSchema,
  reviewRequestSchema,
  reviewReportSchema,
  updateBranchSchema,
  mergeReviewSchema,
  mergeQueueQuerySchema,
  mergeVerifySchema,
  mergeVerifyProcessSchema,
  rollbackSchema,
  queueIdPathParam,
  conflictReportSchema,
  webhookDeliveriesSchema,
  idPathParam,
  providerPathParam,
  isValidGitRef,
};
