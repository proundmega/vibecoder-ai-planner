const { transaction } = require('../db');
const PhaseService = require('./PhaseService');
const { NotFoundError, ConflictError } = require('../errors/HttpError');

/**
 * fg-32d1: phase-aware fix escalation (FR9).
 *
 * One implementation for every caller: the attempt limit (`fix/fail`), the
 * round cap (`FIX_MAX_ROUNDS`), the no-progress rule and the reviewer/human
 * `fix/escalate` route.
 *
 * - `review`: `review -> human_approval`;
 * - `in_progress`: `in_progress -> review -> human_approval`;
 * - `human_approval`: no-op, still idempotent;
 * - any other phase: fail closed before writing, so no invalid transition.
 *
 * Escalation never auto-merges or auto-approves: it only moves the ticket to
 * a human and marks the cache/request.
 */
class FixEscalationService {
  /**
   * @param {number|string} ticketId
   * @param {object} [options]
   * @param {string} [options.reason] why a human is needed
   * @param {string} [options.requestId] the fix request to mark escalated
   * @param {object} [options.details] extra values for the phase history
   * @param {'system'|'agent'|'human'} [options.actorType]
   * @param {string|number} [options.actorId]
   */
  async escalate(ticketId, options = {}) {
    return transaction((client) => this.escalateWithClient(client, ticketId, options));
  }

  async escalateWithClient(client, ticketOrId, options = {}) {
    const {
      reason = 'fix_escalated',
      requestId = null,
      details = null,
      actorType = 'system',
      actorId = null,
    } = options;

    let ticket = typeof ticketOrId === 'object' && ticketOrId !== null
      && ticketOrId.id != null
      ? ticketOrId
      : (await client.query(
        `SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [ticketOrId]
      )).rows[0];
    if (!ticket) {
      throw new NotFoundError('Ticket not found');
    }

    if (requestId != null) {
      const request = await client.query(
        `SELECT id, ticket_id FROM ticket_fix_requests WHERE id = $1 FOR UPDATE`,
        [requestId]
      );
      if (request.rows.length === 0
          || Number(request.rows[0].ticket_id) !== Number(ticket.id)) {
        throw new NotFoundError('Fix request not found for this ticket');
      }
    }

    const metadata = {
      reason,
      ...(requestId != null ? { requestId } : {}),
      ...(details && typeof details === 'object' && !Array.isArray(details)
        ? details
        : {}),
    };

    let phase = ticket.phase || 'draft';
    let transitioned = false;
    if (phase === 'human_approval') {
      // Already with a human: idempotent no-op.
    } else {
      if (phase === 'in_progress') {
        await PhaseService.applyTransition(client, ticket, 'review', {
          actorType,
          actorId,
          metadata,
        });
        phase = 'review';
        ticket = { ...ticket, phase: 'review' };
      }
      if (phase !== 'review') {
        throw new ConflictError(
          `Cannot escalate a fix from phase ${ticket.phase || 'unset'}`);
      }
      await PhaseService.applyTransition(client, ticket, 'human_approval', {
        actorType,
        actorId,
        metadata,
      });
      transitioned = true;
    }

    await client.query(
      `UPDATE tickets
          SET review_state = 'escalated', updated_at = NOW()
        WHERE id = $1`,
      [ticket.id]
    );
    if (requestId != null) {
      await client.query(
        `UPDATE ticket_fix_requests
            SET state = 'escalated',
                claimed_by = NULL,
                lease_expires_at = NULL,
                next_attempt_at = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [requestId]
      );
    }

    return {
      ticketId: ticket.id,
      escalated: transitioned,
      noOp: !transitioned,
      reason,
    };
  }
}

const service = new FixEscalationService();
module.exports = service;
module.exports.FixEscalationService = FixEscalationService;
