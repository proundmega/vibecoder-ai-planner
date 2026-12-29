const { pool } = require('../db');
const DependencyService = require('./DependencyService');
const TicketReadinessService = require('./TicketReadinessService');
const FixDispatchService = require('./FixDispatchService');
const FixRequestService = require('./FixRequestService');
const RequirementTraceService = require('./RequirementTraceService');
const TicketCompletionService = require('./TicketCompletionService');
const TicketPlanningService = require('./TicketPlanningService');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  ReadinessError,
} = require('../errors/HttpError');
const { TICKET_PHASES, PHASE_TO_STATUS } = require('../constants/ticketPhases');
const logger = require('../utils/logger');

function traceActor(actorType, actorId) {
  return {
    type: actorType === 'agent' ? 'agent' : (actorType === 'system' ? 'system' : 'user'),
    userId: actorType === 'human' ? actorId : null,
    agentId: actorType === 'agent' ? actorId : null,
    role: actorType,
  };
}

class PhaseService {
  constructor() {
    this.ALLOWED_TRANSITIONS = {
      draft: ['planning'],
      planning: ['plan_approved', 'draft'],
      plan_approved: ['assigned', 'planning'],
      assigned: ['in_progress', 'planning'],
      // `backlog` is a ticket status, not a phase; returning to backlog goes
      // through the status endpoint. Advertising it here would make
      // /phases/allowed return a target the phase validator rejects.
      in_progress: ['review', 'blocked'],
      blocked: ['in_progress'],
      review: ['human_approval', 'in_progress'],
      human_approval: ['done', 'review'],
      done: ['deployed', 'in_progress'],
      deployed: ['done'],
    };

    // fg-138 follow-up: the validator and the transition graph share one phase
    // set, so a new phase cannot be accepted by one and rejected by the other.
    const transitionPhases = Object.keys(this.ALLOWED_TRANSITIONS);
    const unknown = transitionPhases.filter((phase) => !TICKET_PHASES.includes(phase));
    const missing = TICKET_PHASES.filter((phase) => !transitionPhases.includes(phase));
    const invalidTargets = [];
    for (const [fromPhase, targets] of Object.entries(this.ALLOWED_TRANSITIONS)) {
      for (const target of targets) {
        if (!TICKET_PHASES.includes(target)) invalidTargets.push(`${fromPhase}->${target}`);
      }
    }
    if (unknown.length || missing.length || invalidTargets.length) {
      throw new Error(
        `PhaseService phases drift from constants/ticketPhases: `
          + `unknown=[${unknown.join(', ')}] missing=[${missing.join(', ')}] `
          + `invalidTargets=[${invalidTargets.join(', ')}]`
      );
    }

    // fg-138 / fg-31 D5: phases a reviewer may reconcile to `review` once the
    // ticket already reports status=review. `blocked` and the approval/terminal
    // phases are not safe to move without a human.
    this.RECONCILABLE_TO_REVIEW = [
      'draft',
      'planning',
      'plan_approved',
      'assigned',
      'in_progress',
    ];

    this.PHASE_TO_STATUS = PHASE_TO_STATUS;
  }

  /**
   * Apply one phase transition.
   *
   * `actorType` is trusted input: the HTTP route derives it from the
   * credential (and rejects a body mismatch) and only internal callers may
   * pass 'system'. Any new caller that accepts untrusted input must derive
   * the actor itself; in particular, `actorType: 'human'` is what enables the
   * manual fix dispatch below.
   */
  async transition(
    ticketId,
    toPhase,
    actorType = 'system',
    actorId = null,
    metadata = null,
    options = {}
  ) {
    // fg-32c2b: a human `review -> in_progress` with feedback is a manual fix
    // dispatch. The branch/provider preflight runs before the transaction so
    // no lock is held across provider latency; `off` keeps the old behaviour.
    const manualFix = await FixDispatchService.prepareManual(ticketId, {
      toPhase,
      actorType,
      metadata,
    });
    const client = await pool.connect();
    let committed = false;
    let readiness = null;
    let planningMetadataApplied = false;
    let transitionResult = null;
    try {
      await client.query('BEGIN');

      const ticketResult = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [ticketId]
      );

      if (ticketResult.rows.length === 0) {
        throw new NotFoundError('Ticket not found');
      }

      const ticket = ticketResult.rows[0];
      if (ticket.archived_at) {
        throw new ConflictError('Archived tickets must be restored before changing phase');
      }
      const currentPhase = ticket.phase || 'draft';

      const allowed = this.ALLOWED_TRANSITIONS[currentPhase] || [];
      if (!allowed.includes(toPhase)) {
        throw new ValidationError(
          `Cannot transition from '${currentPhase}' to '${toPhase}'. Allowed: ${allowed.join(', ')}`
        );
      }

      const newStatus = this.PHASE_TO_STATUS[toPhase] || ticket.status;
      const skipCompletionGate = options?.skipCompletionGate === true;

      // FLOW-7: phase transitions into done use the same completion gate as
      // status updates. Only the merge path may skip it after verifying human
      // approval, checks and the pinned review head.
      // Re-deploying an already-done legacy ticket (phase `deployed`) does not
      // enter completion again, so its prior completion facts are not required.
      if (toPhase === 'done' && ticket.status !== 'done' && !skipCompletionGate) {
        await TicketCompletionService.assertCanComplete(ticketId, { db: client });
      }

      // bp-134/fg-45: gate entering execution. fg-45 evaluates the target, so
      // `assigned`, `in_progress` and `blocked` are all gated; a grandfathered
      // or ready ticket still passes.
      if (newStatus === 'in_progress') {
        await DependencyService.assertReady(ticketId, {
          client,
          lock: true,
          action: `phase_transition:${toPhase}`,
        });
        readiness = await TicketReadinessService.assertReadyForExecution(ticketId, {
          toStatus: newStatus,
          toPhase,
          source: `phase_transition:${toPhase}`,
          actor: {
            type: actorType === 'agent' ? 'agent' : (actorType === 'system' ? 'system' : 'user'),
            userId: actorType === 'human' ? actorId : null,
            agentId: actorType === 'agent' ? actorId : null,
            role: actorType,
          },
          db: client,
        });
      }

      let fixRequest = null;
      let fixRequestCreated = false;
      if (manualFix && manualFix.branchResolution) {
        // The fix service owns the review -> in_progress transition, its phase
        // history row and the request insert, in this transaction.
        const result = await FixRequestService.createOrEnsureWithClient(
          client,
          ticketId,
          { feedback: manualFix.feedback },
          {
            db: client,
            actorId,
            branchResolution: manualFix.branchResolution,
            // Keep the caller's reason/action on the manual fix history row.
            phaseMetadata: metadata,
          }
        );
        fixRequest = result.request;
        fixRequestCreated = result.created;
      } else {
        await this.applyTransition(client, ticket, toPhase, {
          actorType,
          actorId,
          metadata,
          reviewedSha: options?.reviewedSha ?? null,
          // transition() ran the readiness gate above when the target is
          // execution; the helper's guard only protects other callers.
          readinessChecked: newStatus === 'in_progress',
          completionChecked: toPhase === 'done',
        });
      }

      await client.query('COMMIT');
      committed = true;
      planningMetadataApplied = toPhase === 'plan_approved'
        && actorType === 'human'
        && metadata
        && typeof metadata === 'object'
        && !Array.isArray(metadata)
        && (metadata.template !== undefined || metadata.content !== undefined);

      transitionResult = { ticketId, fromPhase: currentPhase, toPhase, status: newStatus };
      if (fixRequest) {
        transitionResult.fixRequest = fixRequest;
        transitionResult.created = fixRequestCreated;
      } else if (manualFix?.existing) {
        // Retry of an already-queued request: the ticket only needed moving.
        transitionResult.fixRequest = manualFix.existing;
        transitionResult.created = false;
      }
    } catch (error) {
      if (!committed) await client.query('ROLLBACK');
      if (error instanceof ReadinessError) await TicketReadinessService.emitBlocked(error.result);
      throw error;
    } finally {
      client.release();
    }
    if (readiness && readiness.blocked) await TicketReadinessService.emitBlocked(readiness);
    if (planningMetadataApplied) {
      await this._refreshPlanningMetadataEffects(ticketId, actorId);
    }
    if (toPhase === 'review') {
      await this._enqueueQa(ticketId);
    } else if (toPhase === 'human_approval' || toPhase === 'done') {
      await this._cancelQa(ticketId, 'ticket_not_review');
    }
    return transitionResult;
  }

  async _enqueueQa(ticketId) {
    try {
      const QaVerificationService = require('./QaVerificationService');
      await QaVerificationService.enqueueForTicket(ticketId);
    } catch (error) {
      logger.debug?.(`QA enqueue skipped for ticket ${ticketId}: ${error.message}`);
    }
  }

  async _cancelQa(ticketId, reason) {
    try {
      const QaVerificationService = require('./QaVerificationService');
      await QaVerificationService.cancelForTicket(ticketId, reason);
    } catch (error) {
      logger.debug?.(`QA cancel skipped for ticket ${ticketId}: ${error.message}`);
    }
  }

  /**
   * fg-138 / fg-31 D5: align the phase with `status=review` before an automated
   * review. The build path sets `status=review` without a phase transition, so
   * a reviewer would otherwise see `phase=draft/in_progress` and could never
   * approve. This only ever moves to `review`, only for a ticket whose status
   * is already `review`, and is idempotent.
   *
   * @returns {{ticketId: number, fromPhase: string, toPhase: string,
   *   status: string, idempotent: boolean}}
   */
  async reconcileToReview(ticketId, actorType = 'system', actorId = null) {
    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const ticketResult = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [ticketId]
      );
      if (ticketResult.rows.length === 0) {
        throw new NotFoundError('Ticket not found');
      }
      const ticket = ticketResult.rows[0];
      if (ticket.status !== 'review') {
        throw new ConflictError(
          `Cannot reconcile phase to review: ticket status is '${ticket.status}'`
        );
      }
      const currentPhase = ticket.phase || 'draft';
      if (currentPhase === 'review') {
        await client.query('COMMIT');
        committed = true;
        await this._enqueueQa(ticketId);
        return {
          ticketId,
          fromPhase: currentPhase,
          toPhase: 'review',
          status: ticket.status,
          idempotent: true,
        };
      }
      if (!this.RECONCILABLE_TO_REVIEW.includes(currentPhase)) {
        throw new ConflictError(
          `Cannot reconcile phase '${currentPhase}' to review for ticket ${ticketId}`
        );
      }

      await client.query(
        'UPDATE tickets SET phase = $1, updated_at = NOW() WHERE id = $2',
        ['review', ticketId]
      );
      await client.query(
        `INSERT INTO ticket_phases
           (ticket_id, from_phase, to_phase, actor_type, actor_id, metadata, created_at)
         VALUES ($1, $2, 'review', $3, $4, $5, NOW())`,
        [
          ticketId,
          currentPhase,
          actorType,
          actorId == null ? null : String(actorId),
          JSON.stringify({ source: 'reviewer_reconcile' }),
        ]
      );
      await client.query('COMMIT');
      committed = true;
      await this._enqueueQa(ticketId);
      return {
        ticketId,
        fromPhase: currentPhase,
        toPhase: 'review',
        status: ticket.status,
        idempotent: false,
      };
    } catch (error) {
      if (!committed) await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Internal provider-merged reconciliation: a review already merged on the
   * provider is accepted as done regardless of the ticket's prior phase. The
   * phase history keeps the prior phase and metadata so external merges are
   * auditable; direct callers cannot reach this through the generic route and
   * the provider merge evidence is the completion fact, so this path is
   * intentionally outside the generic completion gate.
   */
  async reconcileMerged(ticketId, {
    actorType = 'human',
    actorId = null,
    metadata = null,
  } = {}) {
    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const ticketResult = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [ticketId]
      );
      if (ticketResult.rows.length === 0) {
        throw new NotFoundError('Ticket not found');
      }
      const ticket = ticketResult.rows[0];
      const currentPhase = ticket.phase || 'draft';
      if (currentPhase === 'done' && ticket.status === 'done') {
        await client.query('COMMIT');
        committed = true;
        return {
          ticketId,
          fromPhase: currentPhase,
          toPhase: 'done',
          status: 'done',
          idempotent: true,
        };
      }

      await client.query(
        "UPDATE tickets SET phase = 'done', status = 'done', updated_at = NOW() WHERE id = $1",
        [ticketId]
      );
      await client.query(
        `INSERT INTO ticket_phases
           (ticket_id, from_phase, to_phase, actor_type, actor_id, metadata, created_at)
         VALUES ($1, $2, 'done', $3, $4, $5, NOW())`,
        [
          ticketId,
          currentPhase,
          actorType,
          actorId == null ? null : String(actorId),
          JSON.stringify(metadata || { source: 'external_merge_reconcile' }),
        ]
      );
      await client.query('COMMIT');
      committed = true;
      return {
        ticketId,
        fromPhase: currentPhase,
        toPhase: 'done',
        status: 'done',
        idempotent: false,
      };
    } catch (error) {
      if (!committed) await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async _applyDraftMetadata(client, ticketId, metadata) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return;
    const sets = [];
    const vals = [];
    let idx = 1;
    if (metadata.title !== undefined) {
      if (typeof metadata.title !== 'string' || !metadata.title.trim()) {
        throw new ValidationError('Draft title must be a non-empty string');
      }
      const title = metadata.title.trim();
      if (title.length > 500) throw new ValidationError('Draft title must not exceed 500 characters');
      sets.push(`title = $${idx++}`);
      vals.push(title);
    }
    if (metadata.description !== undefined) {
      if (typeof metadata.description !== 'string') {
        throw new ValidationError('Draft description must be a string');
      }
      const description = metadata.description.trim();
      if (description.length > 10000) {
        throw new ValidationError('Draft description must not exceed 10000 characters');
      }
      sets.push(`description = $${idx++}`);
      vals.push(description);
    }
    if (metadata.priority !== undefined) {
      const priorities = ['low', 'medium', 'high', 'critical', 'urgent'];
      if (!priorities.includes(metadata.priority)) {
        throw new ValidationError(`Draft priority must be one of: ${priorities.join(', ')}`);
      }
      sets.push(`priority = $${idx++}`);
      vals.push(metadata.priority);
    }
    if (sets.length === 0) return;
    sets.push('updated_at = NOW()');
    vals.push(ticketId);
    await client.query(
      `UPDATE tickets SET ${sets.join(', ')} WHERE id = $${idx}`,
      vals
    );
  }

  async _applyPlanningMetadata(client, ticketId, metadata, actorType, actorId) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return;
    const createdBy = actorType === 'human' && actorId != null ? actorId : null;
    if (metadata.template !== undefined) {
      if (typeof metadata.template !== 'string' || !metadata.template.trim()) {
        throw new ValidationError('Planning template must be a non-empty string');
      }
      const templateName = metadata.template.trim();
      await TicketPlanningService.applyTemplate(
        ticketId,
        templateName,
        createdBy,
        actorType === 'human' ? 'member' : actorType,
        { client }
      );
    }
    if (metadata.content !== undefined) {
      if (typeof metadata.content !== 'string') {
        throw new ValidationError('Planning content must be a string');
      }
      if (metadata.content.trim()) {
        await TicketPlanningService.upsertWithClient(
          client,
          ticketId,
          'planning.md',
          metadata.content,
          createdBy
        );
      }
    }
  }

  async _refreshPlanningMetadataEffects(ticketId, actorId) {
    const actor = {
      type: 'user',
      userId: actorId == null ? null : actorId,
      role: 'member',
    };
    if (actor.userId != null) {
      try {
        const roleResult = await pool.query(
          'SELECT role FROM users WHERE id = $1',
          [actor.userId]
        );
        if (roleResult?.rows?.[0]?.role) actor.role = roleResult.rows[0].role;
      } catch (error) {
        logger.warn(`[readiness] could not resolve actor role for ticket ${ticketId}: ${error.message}`);
      }
    }
    try {
      const files = await TicketPlanningService.list(ticketId, actorId);
      const contents = {};
      for (const file of files) contents[file.key] = file.content;
      await TicketReadinessService.seedCriteriaFromPlanning(ticketId, contents, actor);
    } catch (error) {
      logger.warn(`[readiness] skipped criteria seed for ticket ${ticketId}: ${error.message}`);
    }
    try {
      await TicketReadinessService.refreshReadyState(ticketId, actor);
    } catch (error) {
      logger.warn(`[readiness] could not refresh ready state for ticket ${ticketId}: ${error.message}`);
    }
  }

  /**
   * Validate and apply one transition inside a caller-owned transaction.
   *
   * <p>The caller has already locked the ticket row and owns commit/rollback.
   * The fix completion path uses this so the fix request, the ticket cache
   * fields and the phase history commit together. Entering `in_progress`
   * still needs the readiness gate in {@link transition}.</p>
   *
   * @returns {{fromPhase: string, toPhase: string, status: string}}
   */
  async applyTransition(client, ticket, toPhase, {
    actorType = 'system',
    actorId = null,
    metadata = null,
    readinessChecked = false,
    completionChecked = false,
    reviewedSha = null,
  } = {}) {
    if (!ticket || ticket.id == null) {
      throw new ValidationError('A locked ticket row is required');
    }
    if (ticket.archived_at || ticket.archivedAt) {
      throw new ConflictError('Archived tickets must be restored before changing phase');
    }
    const ticketId = ticket.id;
    const currentPhase = ticket.phase || 'draft';
    const newStatus = this.PHASE_TO_STATUS[toPhase] || ticket.status;
    const allowed = this.ALLOWED_TRANSITIONS[currentPhase] || [];
    if (!allowed.includes(toPhase)) {
      throw new ValidationError(
        `Cannot transition from '${currentPhase}' to '${toPhase}'. Allowed: ${allowed.join(', ')}`
      );
    }
    if (newStatus === 'in_progress' && !readinessChecked) {
      // Entering execution is gated; do not let a caller skip it.
      throw new ValidationError(
        `Use transition() to enter '${toPhase}': it runs the readiness gate`);
    }
    if (toPhase === 'done' && ticket.status !== 'done' && !completionChecked) {
      await TicketCompletionService.assertCanComplete(ticketId, { db: client });
    }

    // Only human callers may apply UI metadata edits; agent callers still
    // record metadata in phase history but cannot rewrite ticket/planning data.
    if (toPhase === 'planning' && actorType === 'human') {
      await this._applyDraftMetadata(client, ticketId, metadata);
    }
    if (toPhase === 'plan_approved' && actorType === 'human') {
      await this._applyPlanningMetadata(client, ticketId, metadata, actorType, actorId);
    }

    // fg-51 FR7: gate every entry to human_approval here so escalations and
    // any other applyTransition caller cannot bypass it. `warn` records and
    // allows; `enforce` throws before the phase history is written. A ticket
    // without a snapshot is grandfathered (NFR5).
    let resolvedReviewedSha = null;
    if (toPhase === 'human_approval') {
      const explicitSha = reviewedSha != null && String(reviewedSha).trim() !== ''
        ? String(reviewedSha).trim()
        : null;
      resolvedReviewedSha = explicitSha || ticket.reviewed_sha || null;
      // `tickets.reviewed_sha` is populated by the fix flow; a first review
      // may only have a completed approving primary attempt, so fall back to
      // it rather than silently skipping the stale-SHA check.
      if (!resolvedReviewedSha) {
        const attempt = await client.query(
          `SELECT reviewed_sha
             FROM ticket_review_attempts
            WHERE ticket_id = $1
              AND status = 'completed'
              AND verdict = 'approve'
              AND review_pass = 'primary'
            ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
            LIMIT 1`,
          [ticketId]
        );
        resolvedReviewedSha = attempt.rows[0]?.reviewed_sha || null;
      }
      await RequirementTraceService.assertGate(ticketId, {
        sha: resolvedReviewedSha,
        actor: traceActor(actorType, actorId),
        db: client,
      });
    }

    // Persist the approved head only when entering human_approval. Other
    // transitions (notably fix completion back to review) already own the
    // ticket's reviewed_sha; writing a stale snapshot here would revert it.
    if (toPhase === 'human_approval') {
      await client.query(
        `UPDATE tickets SET phase = $1, status = $2,
                reviewed_sha = COALESCE($3, reviewed_sha),
                updated_at = NOW()
          WHERE id = $4`,
        [toPhase, newStatus, resolvedReviewedSha, ticketId]
      );
    } else {
      await client.query(
        'UPDATE tickets SET phase = $1, status = $2, updated_at = NOW() WHERE id = $3',
        [toPhase, newStatus, ticketId]
      );
    }

    await client.query(
      `INSERT INTO ticket_phases (ticket_id, from_phase, to_phase, actor_type, actor_id, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
      [ticketId, currentPhase, toPhase, actorType, actorId,
        metadata ? JSON.stringify(metadata) : null]
    );

    return { fromPhase: currentPhase, toPhase, status: newStatus };
  }

  async getAllowedNextPhases(ticketId) {
    const ticketResult = await pool.query(
      'SELECT phase FROM tickets WHERE id = $1 AND deleted_at IS NULL',
      [ticketId]
    );

    if (ticketResult.rows.length === 0) {
      throw new NotFoundError('Ticket not found');
    }

    const currentPhase = ticketResult.rows[0].phase || 'draft';
    return this.ALLOWED_TRANSITIONS[currentPhase] || [];
  }

  async getCurrentPhase(ticketId) {
    const ticketResult = await pool.query(
      'SELECT phase FROM tickets WHERE id = $1 AND deleted_at IS NULL',
      [ticketId]
    );

    if (ticketResult.rows.length === 0) {
      throw new NotFoundError('Ticket not found');
    }

    return ticketResult.rows[0].phase || 'draft';
  }

  async getPhaseHistory(ticketId) {
    const result = await pool.query(
      `SELECT from_phase, to_phase, actor_type, actor_id, metadata, created_at
       FROM ticket_phases
       WHERE ticket_id = $1
       ORDER BY created_at ASC`,
      [ticketId]
    );

    return result.rows;
  }

  getPhaseToStatus() {
    return this.PHASE_TO_STATUS;
  }
}

module.exports = new PhaseService();
