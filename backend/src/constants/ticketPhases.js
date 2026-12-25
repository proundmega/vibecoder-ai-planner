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

const PHASE_TO_STATUS = Object.freeze({
  draft: 'backlog',
  planning: 'backlog',
  plan_approved: 'backlog',
  assigned: 'in_progress',
  in_progress: 'in_progress',
  blocked: 'in_progress',
  review: 'review',
  human_approval: 'review',
  done: 'done',
  deployed: 'done',
});

const STATUS_DEFAULT_PHASE = Object.freeze({
  backlog: 'draft',
  in_progress: 'in_progress',
  review: 'review',
  done: 'done',
});

/**
 * Keep the phase compatible with a ticket status write (FLOW-1). A detailed
 * phase that already maps to the target status is preserved; otherwise the
 * status picks its canonical phase. Unknown statuses leave the phase alone.
 */
function phaseForStatusChange(currentPhase, status) {
  if (!Object.prototype.hasOwnProperty.call(STATUS_DEFAULT_PHASE, status)) {
    return currentPhase || 'draft';
  }
  if (currentPhase && PHASE_TO_STATUS[currentPhase] === status) {
    return currentPhase;
  }
  return STATUS_DEFAULT_PHASE[status];
}

/**
 * SQL form of phaseForStatusChange for raw bulk UPDATE statements. Preserves
 * detailed phases that map to the target status; otherwise picks the status's
 * canonical phase. `alias` is always an internal SQL identifier.
 */
function phaseForStatusSql(status, alias = 't') {
  if (!Object.prototype.hasOwnProperty.call(STATUS_DEFAULT_PHASE, status)) {
    throw new Error(`Unknown ticket status: ${status}`);
  }
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) {
    throw new Error(`Invalid SQL alias: ${alias}`);
  }
  const compatible = Object.entries(PHASE_TO_STATUS)
    .filter(([, mappedStatus]) => mappedStatus === status)
    .map(([phase]) => `'${phase.replace(/'/g, "''")}'`);
  const fallback = STATUS_DEFAULT_PHASE[status].replace(/'/g, "''");
  return `CASE WHEN ${alias}.phase IN (${compatible.join(', ')}) `
    + `THEN ${alias}.phase ELSE '${fallback}' END`;
}

module.exports = {
  TICKET_PHASES,
  PHASE_TO_STATUS,
  STATUS_DEFAULT_PHASE,
  phaseForStatusChange,
  phaseForStatusSql,
};
