const Joi = require('joi');

const JOB_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const MAX_JOB_PATH = 240;

function isValidJobPath(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_JOB_PATH) return false;
  if (trimmed.startsWith('/') || trimmed.endsWith('/')) return false;
  return trimmed.split('/').every(segment => (
    segment !== '.' && segment !== '..' && JOB_SEGMENT.test(segment)
  ));
}

const jobPath = Joi.string()
  .trim()
  .max(MAX_JOB_PATH)
  .custom((value, helpers) => (isValidJobPath(value) ? value : helpers.error('any.invalid')))
  .messages({ 'any.invalid': 'must be a valid Jenkins job path' });

const sha = Joi.string()
  .trim()
  .lowercase()
  .pattern(/^[0-9a-f]{40}([0-9a-f]{24})?$/)
  .messages({ 'string.pattern.base': 'must be a full commit SHA' });

const apiTokenRequired = Joi.string().trim().min(1).max(4096);
const configFields = {
  baseUrl: Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(2000),
  username: Joi.string().trim().min(1).max(200),
  apiToken: Joi.string().trim().min(1).max(4096).allow(null),
  allowedJobs: Joi.array().items(jobPath).min(1).max(50).unique(),
  defaultJob: jobPath,
  checkName: Joi.string().trim().min(1).max(100)
    .pattern(/^[A-Za-z0-9][A-Za-z0-9 _./:-]{0,99}$/)
    .messages({ 'string.pattern.base': 'must be a valid check name' }),
  requiredCheck: Joi.boolean(),
  enabled: Joi.boolean(),
};

const ciConfigSchema = Joi.object({
  baseUrl: configFields.baseUrl.required(),
  username: configFields.username.required(),
  apiToken: apiTokenRequired.required(),
  allowedJobs: configFields.allowedJobs.required(),
  defaultJob: configFields.defaultJob.required(),
  checkName: configFields.checkName.default('jenkins'),
  requiredCheck: configFields.requiredCheck.default(true),
  enabled: configFields.enabled.default(true),
});

const ciConfigUpdateSchema = Joi.object({
  baseUrl: configFields.baseUrl,
  username: configFields.username,
  apiToken: configFields.apiToken,
  allowedJobs: configFields.allowedJobs,
  defaultJob: configFields.defaultJob,
  checkName: configFields.checkName,
  requiredCheck: configFields.requiredCheck,
  enabled: configFields.enabled,
}).min(1);

const ciTestSchema = Joi.object({
  baseUrl: configFields.baseUrl,
  username: configFields.username,
  apiToken: configFields.apiToken,
  allowedJobs: configFields.allowedJobs,
  defaultJob: configFields.defaultJob,
  checkName: configFields.checkName,
  requiredCheck: configFields.requiredCheck,
  enabled: configFields.enabled,
});

const triggerBuildSchema = Joi.object({
  job: jobPath.optional(),
  sha: sha.optional(),
});

const listBuildsSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  offset: Joi.number().integer().min(0).max(10000).default(0),
});

const logQuerySchema = Joi.object({
  offset: Joi.number().integer().min(0).max(10_000_000).default(0),
  limit: Joi.number().integer().min(1).max(65536).default(32768),
});

const reconcileQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
});

module.exports = {
  isValidJobPath,
  ciConfigSchema,
  ciConfigUpdateSchema,
  ciTestSchema,
  triggerBuildSchema,
  listBuildsSchema,
  logQuerySchema,
  reconcileQuerySchema,
  jobPathSchema: jobPath,
  shaSchema: sha,
};
