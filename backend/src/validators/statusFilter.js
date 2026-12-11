const Joi = require('joi');
const { TICKET_PHASES } = require('../constants/ticketPhases');

const TICKET_STATUSES = ['backlog', 'in_progress', 'review', 'done'];
const PRIORITIES = ['low', 'medium', 'high', 'critical', 'urgent'];

const statusFilterSchema = Joi.object({
  status: Joi.string().valid(...TICKET_STATUSES).optional(),
  phase: Joi.string().valid(...TICKET_PHASES).optional(),
  priority: Joi.string().valid(...PRIORITIES).optional(),
  is_active: Joi.boolean().optional(),
  search: Joi.string().max(500).optional(),
})
  // The project list only applies a phase filter beside a status filter.
  // Reject a lone phase instead of silently returning the unfiltered list.
  .with('phase', 'status');

module.exports = { statusFilterSchema, TICKET_PHASES };
