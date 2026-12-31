const Joi = require('joi');

const idOrUuid = Joi.alternatives().try(
  Joi.number().integer().positive(),
  Joi.string().pattern(/^\d+$/),
  Joi.string().uuid()
);

const taskSchema = Joi.object({
  taskKey: Joi.string().pattern(/^[a-z][a-z0-9_-]{0,63}$/),
  key: Joi.string().pattern(/^[a-z][a-z0-9_-]{0,63}$/),
  task_key: Joi.string().pattern(/^[a-z][a-z0-9_-]{0,63}$/),
  role: Joi.string().valid('architect', 'builder', 'fixer', 'reviewer'),
  title: Joi.string().max(240),
  description: Joi.string().max(4000).allow('', null),
  dependsOn: Joi.array().items(Joi.string().max(64)).max(16),
  depends_on: Joi.array().items(Joi.string().max(64)).max(16),
  writeScope: Joi.array().items(Joi.string().max(512)).max(64),
  write_scope: Joi.array().items(Joi.string().max(512)).max(64),
  baseBranch: Joi.string().max(200).allow(null, ''),
  baseSha: Joi.string().max(80).allow(null, ''),
  acceptanceChecks: Joi.array().max(20),
  budget: Joi.object({
    maxCostUsd: Joi.number().min(0).max(10000).allow(null),
    maxRetries: Joi.number().integer().min(0).max(10),
    maxDurationSeconds: Joi.number().integer().min(1).max(86400).allow(null),
    maxTokens: Joi.number().integer().min(1).max(10000000).allow(null),
  }).unknown(false),
  priority: Joi.number().integer().min(-100).max(100),
  position: Joi.number().integer().min(0).max(10000),
}).unknown(true);

const planBodySchema = Joi.object({
  tasks: Joi.array().items(taskSchema).min(1).max(32),
  plan: Joi.object({ tasks: Joi.array().items(taskSchema).min(1).max(32) }).unknown(true),
  graph: Joi.object({ tasks: Joi.array().items(taskSchema).min(1).max(32) }).unknown(true),
  baseBranch: Joi.string().max(200).allow(null, ''),
  baseSha: Joi.string().max(80).allow(null, ''),
  integrationBranch: Joi.string().max(240).allow(null, ''),
}).unknown(true);

const createPlanSchema = { body: planBodySchema };
const revisePlanSchema = { body: planBodySchema };
const rejectPlanSchema = { body: Joi.object({ reason: Joi.string().max(500).allow('', null) }).unknown(true) };

const taskApprovalSchema = { body: Joi.object({
  decision: Joi.string().valid('approve', 'reject').required(),
  headSha: Joi.string().pattern(/^[0-9a-fA-F]{7,64}$/).allow(null, ''),
  attempt: Joi.number().integer().min(1).max(1000).allow(null),
  scopeType: Joi.string().valid('task', 'integration', 'plan'),
  reason: Joi.string().max(500).allow('', null),
}).unknown(true) };

const integrationApprovalSchema = { body: Joi.object({
  decision: Joi.string().valid('approve', 'reject').required(),
  headSha: Joi.string().pattern(/^[0-9a-fA-F]{7,64}$/).required(),
  planId: idOrUuid.allow(null),
  reason: Joi.string().max(500).allow('', null),
}).unknown(true) };

const handoffSchema = { body: Joi.object({
  schemaVersion: Joi.number().integer().valid(1).required(),
  taskId: idOrUuid.allow(null),
  attempt: Joi.number().integer().min(1).max(1000),
  role: Joi.string().valid('architect', 'builder', 'fixer', 'reviewer').required(),
  status: Joi.string().valid('succeeded', 'failed', 'blocked').required(),
  planRef: Joi.alternatives().try(Joi.string().max(200), Joi.object()).required(),
  branch: Joi.string().max(240).required(),
  headSha: Joi.string().pattern(/^[0-9a-fA-F]{7,64}$/).required(),
  diffSummary: Joi.object().optional(),
  verification: Joi.object().optional(),
  findings: Joi.array().max(50).optional(),
  decisions: Joi.array().max(30).items(Joi.string().max(2000)).optional(),
  residualRisks: Joi.array().max(30).items(Joi.string().max(2000)).optional(),
  openQuestions: Joi.array().max(30).items(Joi.string().max(2000)).optional(),
  artifactRef: Joi.string().max(500).allow(null, ''),
}).unknown(true) };

const taskRunSchema = { body: Joi.object({
  branch: Joi.string().max(240).allow(null, ''),
  baseSha: Joi.string().max(80).allow(null, ''),
  workspacePath: Joi.string().max(1000).allow(null, ''),
  sessionId: Joi.string().max(200).allow(null, ''),
  provider: Joi.string().max(64).allow(null, ''),
  model: Joi.string().max(200).allow(null, ''),
  providerBaseUrl: Joi.string().max(500).allow(null, ''),
  providerRegion: Joi.string().max(64).allow(null, ''),
  repoProfileId: Joi.string().uuid().allow(null, ''),
  repoProfileVersion: Joi.number().integer().min(1).allow(null),
}).unknown(true) };

const heartbeatSchema = { body: Joi.object({
  runId: Joi.string().uuid().required(),
  ttlSeconds: Joi.number().integer().min(1).max(86400),
}).unknown(true) };

const integrationRequestSchema = { body: Joi.object({
  planId: idOrUuid.allow(null),
  allowPartial: Joi.boolean(),
}).unknown(true) };

const approvalsQuerySchema = { query: Joi.object({
  limit: Joi.number().integer().min(1).max(200),
  taskId: Joi.string().uuid(),
}).unknown(true) };

module.exports = {
  taskSchema,
  planBodySchema,
  createPlanSchema,
  revisePlanSchema,
  rejectPlanSchema,
  taskApprovalSchema,
  integrationApprovalSchema,
  handoffSchema,
  taskRunSchema,
  heartbeatSchema,
  integrationRequestSchema,
  approvalsQuerySchema,
};
