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
 * a human and marks the cache/request. It always resolves the ticket's active
 * fix request (explicitly or by lookup) and only rewrites a request that is
 * still active, so a completed/failed request is never resurrected.
 */

const ACTIVE_STATES = Object.freeze(['queued', 'claimed', 'fixing']);

class FixEscalationService {
  /**
   * @param {number|string} ticketId
   * @param {object} [options]
   * @param {string} [options.reason] why a human is needed
   * @param {string} [options.requestId] the fix request to mark escalated
   * @param {object} [options.details] extra values for the phase history
   * @param {object} [options.expect] require the locked ticket to still match
   *   `{phase, reviewedSha}` before writing (used by the reviewer paths,
   *   which resolve the attempt before the ticket lock)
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
      expect = null,
      actorType = 'system',
      actorId = null,
    } = options;

    const ticketId = typeof ticketOrId === 'object' && ticketOrId !== null
      && ticketOrId.id != null
      ? ticketOrId.id
      : ticketOrId;

    // Lock order matches claim/complete/fail: request first, then the ticket.
    // A human `fix/escalate` often omits the request id (no API exposes it),
    // so resolve the active request here instead of leaving it claimable in a
    // non-executing ticket. A stale explicit id (completed/failed) does not
    // excuse skipping the active request: it is ignored for marking, but the
    // ticket's active request is still stopped.
    let request = null;
    if (requestId != null) {
      const explicit = (await client.query(
        'SELECT * FROM ticket_fix_requests WHERE id = $1 FOR UPDATE',
        [requestId]
      )).rows[0] || null;
      if (!explicit) {
        throw new NotFoundError('Fix request not found for this ticket');
      }
      if (ticketId != null && Number(explicit.ticket_id) !== Number(ticketId)) {
        throw new NotFoundError('Fix request not found for this ticket');
      }
      if (ACTIVE_STATES.includes(explicit.state)) {
        request = explicit;
      } else {
        request = (await client.query(
          `SELECT * FROM ticket_fix_requests
            WHERE ticket_id = $1
              AND state = ANY($2::text[])
            ORDER BY created_at DESC
            LIMIT 1
            FOR UPDATE`,
          [ticketId, ACTIVE_STATES]
        )).rows[0] || null;
      }
    } else if (ticketId != null) {
      request = (await client.query(
        `SELECT * FROM ticket_fix_requests
          WHERE ticket_id = $1
            AND state = ANY($2::text[])
          ORDER BY created_at DESC
          LIMIT 1
          FOR UPDATE`,
        [ticketId, ACTIVE_STATES]
      )).rows[0] || null;
    }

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

    if (request && Number(request.ticket_id) !== Number(ticket.id)) {
      throw new NotFoundError('Fix request not found for this ticket');
    }

    // The reviewer paths resolve the attempt/no-progress evidence before the
    // ticket lock; re-check the locked ticket so a concurrent new fix or a fix
    // that completed back to review cannot be escalated from a stale attempt.
    if (expect) {
      const currentPhase = ticket.phase || 'draft';
      if (expect.phase && currentPhase !== expect.phase) {
        throw new ConflictError(
          `Ticket phase is ${currentPhase}, expected ${expect.phase}`);
      }
      if (expect.reviewedSha != null) {
        const currentSha = typeof ticket.reviewed_sha === 'string'
          ? ticket.reviewed_sha.trim().toLowerCase()
          : '';
        const expectedSha = String(expect.reviewedSha).trim().toLowerCase();
        // A null cache is legacy/unpopulated and the attempt is authoritative
        // there; a populated cache must still point at the reviewed head.
        if (currentSha && currentSha !== expectedSha) {
          throw new ConflictError(
            'The ticket moved while the fix was being escalated; retry');
        }
      }
    }

    const metadata = {
      reason,
      ...(request ? { requestId: request.id } : {}),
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
    if (request && ACTIVE_STATES.includes(request.state)) {
      await client.query(
        `UPDATE ticket_fix_requests
            SET state = 'escalated',
                claimed_by = NULL,
                lease_expires_at = NULL,
                next_attempt_at = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [request.id]
      );
    }

    return {
      ticketId: ticket.id,
      requestId: request ? request.id : null,
      escalated: transitioned,
      noOp: !transitioned,
      reason,
    };
  }
}

const service = new FixEscalationService();
module.exports = service;
module.exports.FixEscalationService = FixEscalationService;
