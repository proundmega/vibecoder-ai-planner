const Joi = require('joi');

const TICKET_STATUSES = ['backlog', 'in_progress', 'review', 'done'];
const PRIORITIES = ['low', 'medium', 'high', 'critical', 'urgent'];
// fg-138: mirrors PhaseService.ALLOWED_TRANSITIONS' phase set. The reviewer
// filters on phase=review so human_approval tickets are not re-reviewed.
const TICKET_PHASES = [
  'draft',
  'planning',
  'plan_approved',
  'assigned',
  'in_progress',
  'blocked',
  'review',
  'human_approval',
  'done',
  'deployed',
];

const statusFilterSchema = Joi.object({
  status: Joi.string().valid(...TICKET_STATUSES).optional(),
  phase: Joi.string().valid(...TICKET_PHASES).optional(),
  priority: Joi.string().valid(...PRIORITIES).optional(),
  is_active: Joi.boolean().optional(),
  search: Joi.string().max(500).optional(),
});

module.exports = { statusFilterSchema, TICKET_PHASES };
