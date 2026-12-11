/**
 * Canonical ticket phase set (fg-138 follow-up).
 *
 * PhaseService.ALLOWED_TRANSITIONS owns the transition graph; this list is the
 * shared membership set for the API validator. A unit test keeps the two in
 * sync so a new phase cannot be accepted by validation but rejected by the
 * service (or the reverse).
 */
const TICKET_PHASES = Object.freeze([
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
]);

module.exports = { TICKET_PHASES };
