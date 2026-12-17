const Joi = require('joi');
const { containsSecret } = require('../utils/harnessRedaction');

/**
 * fg-37 evaluation harness ingest/query schemas.
 *
 * The API is project-scoped and fail-closed: invalid kinds, metrics, bounds or
 * task shapes are rejected before the service touches PostgreSQL. Nested
 * metadata/diff objects are additionally bounded and redacted by EvalService.
 */

const KINDS = ['coding', 'adversarial', 'calibration'];
const MAX_COST = 999999.999999;
const MAX_INT32 = 2147483647;

const kind = Joi.string().valid(...KINDS);

const identifier = (pattern) => Joi.string().trim().max(128)
  .custom((value, helpers) => (
    containsSecret(value) || !pattern.test(value)
      ? helpers.error('any.invalid')
      : value
  ));
const runKeyIdentifier = identifier(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const taskIdentifier = identifier(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

const nullableMetric = (schema) => schema.allow(null).optional();

const taskSchema = Joi.object({
  taskId: taskIdentifier.required(),
  passed: Joi.boolean().required(),
  guardBlocked: Joi.boolean().allow(null).optional(),
  verifyPassed: Joi.boolean().allow(null).optional(),
  costUsd: nullableMetric(Joi.number().min(0).max(MAX_COST)),
  tokens: nullableMetric(Joi.number().integer().min(0).max(MAX_INT32)),
  durationMs: nullableMetric(Joi.number().integer().min(0).max(MAX_INT32)),
  diff: Joi.object().unknown(true).optional(),
  failureReasons: Joi.array().items(Joi.string().max(500)).max(100).optional(),
  logsPath: Joi.string().trim().max(1024).allow(null, '').optional(),
});

const ingestRunSchema = Joi.object({
  runKey: runKeyIdentifier.required(),
  kind: kind.default('coding'),
  configHash: runKeyIdentifier.required(),
  model: Joi.string().trim().max(200).allow(null, '').optional(),
  provider: Joi.string().trim().max(200).allow(null, '').optional(),
  promptVersion: Joi.string().trim().max(200).allow(null, '').optional(),
  startedAt: Joi.date().iso().required(),
  finishedAt: Joi.date().iso().allow(null).optional(),
  passRate: nullableMetric(Joi.number().min(0).max(1)),
  verifyPassRate: nullableMetric(Joi.number().min(0).max(1)),
  avgCostUsd: nullableMetric(Joi.number().min(0).max(MAX_COST)),
  avgTokens: nullableMetric(Joi.number().integer().min(0).max(MAX_INT32)),
  avgDurationMs: nullableMetric(Joi.number().integer().min(0).max(MAX_INT32)),
  metadata: Joi.object().unknown(true).optional(),
  tasks: Joi.array().items(taskSchema).min(1).max(500).required(),
});

const listRunsQuerySchema = Joi.object({
  kind: kind.optional(),
  limit: Joi.number().integer().min(1).max(100).default(20),
  offset: Joi.number().integer().min(0).max(1000000).default(0),
});

const trendQuerySchema = Joi.object({
  kind: kind.optional(),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

const evalRunIdParam = Joi.string().uuid();

module.exports = {
  KINDS,
  ingestRunSchema,
  listRunsQuerySchema,
  trendQuerySchema,
  evalRunIdParam,
};
