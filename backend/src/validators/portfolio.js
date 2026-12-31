const Joi = require('joi');

const ATTENTION_TYPES = [
  'approval_pending',
  'question_pending',
  'ticket_blocked',
  'ticket_stale',
  'ci_failure',
  'check_failure',
  'merge_queue_failed',
  'merge_conflict',
  'external_merge_reconciled',
  'run_stale',
  'run_error',
  'budget_alert',
  'kill_switch',
  'canary_not_ready',
  'autonomy_sample_pending',
];

const STATE_FILTERS = ['active', 'unread', 'read', 'dismissed', 'all'];
const STATE_VALUES = ['unread', 'read', 'dismissed'];
const SEVERITIES = ['critical', 'high', 'normal', 'info'];

const overviewQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).optional(),
  cursor: Joi.string().max(200).optional(),
});

const attentionQuerySchema = Joi.object({
  projectId: Joi.number().integer().min(1).optional(),
  type: Joi.string().valid(...ATTENTION_TYPES).optional(),
  severity: Joi.string().valid(...SEVERITIES).optional(),
  state: Joi.string().valid(...STATE_FILTERS).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  cursor: Joi.string().max(200).optional(),
});

const attentionStreamQuerySchema = Joi.object({
  projectId: Joi.number().integer().min(1).optional(),
  type: Joi.string().valid(...ATTENTION_TYPES).optional(),
  severity: Joi.string().valid(...SEVERITIES).optional(),
  state: Joi.string().valid(...STATE_FILTERS).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
});

const attentionStateQuerySchema = Joi.object({
  projectId: Joi.number().integer().min(1).optional(),
});

const attentionStateMutationSchema = Joi.object({
  itemId: Joi.string().trim().min(3).max(200).required(),
  projectId: Joi.number().integer().min(1).required(),
  state: Joi.string().valid(...STATE_VALUES).required(),
});

const savedViewFiltersSchema = Joi.object({
  projectId: Joi.number().integer().min(1).allow(null).optional(),
  type: Joi.string().valid(...ATTENTION_TYPES).allow(null).optional(),
  severity: Joi.string().valid(...SEVERITIES).allow(null).optional(),
  state: Joi.string().valid(...STATE_FILTERS).optional(),
}).unknown(false);

const saveViewSchema = Joi.object({
  name: Joi.string().trim().min(1).max(60).required(),
  filters: savedViewFiltersSchema.required(),
});

module.exports = {
  ATTENTION_TYPES,
  STATE_FILTERS,
  STATE_VALUES,
  SEVERITIES,
  overviewQuerySchema,
  attentionQuerySchema,
  attentionStreamQuerySchema,
  attentionStateQuerySchema,
  attentionStateMutationSchema,
  savedViewFiltersSchema,
  saveViewSchema,
};
