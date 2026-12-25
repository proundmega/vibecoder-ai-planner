const { pool } = require('../db');
const { NotFoundError, CompletionApprovalRequiredError } = require('../errors/HttpError');

/**
 * FLOW-2 completion gate. A ticket may move to done only when it has one of
 * the audited completion facts: an approved plan/readiness grandfathered row,
 * an approved approval request, or an active readiness override. Privileged
 * roles do not bypass this service-level check.
 */
class TicketCompletionService {
  async getCompletionFacts(ticketId, { db = pool } = {}) {
    const result = await db.query(
      `SELECT t.plan_approved_at,
              t.readiness_grandfathered_at,
              t.readiness_override_at,
              t.readiness_override_expires_at,
              EXISTS (
                SELECT 1 FROM approval_requests ar
                 WHERE ar.ticket_id = t.id
                   AND ar.status = 'approved'
                   AND ar.approved_at IS NOT NULL
                   AND ar.approved_at >= t.updated_at
              ) AS has_approved_approval
         FROM tickets t
        WHERE t.id = $1 AND t.deleted_at IS NULL`,
      [ticketId]
    );
    if (result.rows.length === 0) throw new NotFoundError('Ticket not found');
    const row = result.rows[0];
    const now = Date.now();
    const overrideExpiry = row.readiness_override_expires_at
      ? new Date(row.readiness_override_expires_at).getTime()
      : null;
    return {
      hasApprovedPlan: Boolean(row.plan_approved_at || row.readiness_grandfathered_at),
      hasApprovedApproval: row.has_approved_approval === true,
      hasActiveOverride: Boolean(row.readiness_override_at)
        && (overrideExpiry == null || overrideExpiry > now),
    };
  }

  async assertCanComplete(ticketId, { db = pool } = {}) {
    const facts = await this.getCompletionFacts(ticketId, { db });
    if (facts.hasApprovedPlan || facts.hasApprovedApproval || facts.hasActiveOverride) {
      return { allowed: true, ...facts };
    }
    throw new CompletionApprovalRequiredError(facts);
  }
}

module.exports = new TicketCompletionService();
