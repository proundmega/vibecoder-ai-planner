const { pool, transaction } = require('../db');
const { ConflictError, NotFoundError, ValidationError } = require('../errors/HttpError');
const logger = require('../utils/logger');
const AutonomyPolicyService = require('./AutonomyPolicyService');
const AutonomyGateService = require('./AutonomyGateService');
const AutonomyRiskService = require('./AutonomyRiskService');
const MergeQueueService = require('./MergeQueueService');
const AutonomySamplingService = require('./AutonomySamplingService');

/**
 * fg-139 backend merge path (FR1, FR2, FR3, FR4, NFR1, NFR2, NFR4).
 *
 * The merger runtime asks for one merge. The backend re-checks the effective
 * canary keys, kill switch, actor separation, final-diff re-score, reviewed
 * SHA, daily cap and the fg-36 merge queue before delegating to the queue.
 */

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function conflict(code, message, details = {}) {
  const error = new ConflictError(message);
  error.code = code;
  error.details = details;
  return error;
}

function sameSha(left, right) {
  return Boolean(left && right)
    && String(left).toLowerCase() === String(right).toLowerCase();
}

async function loadTicket(ticketId) {
  const id = positiveId(ticketId, 'ticketId');
  const { rows } = await pool.query(
    `SELECT t.id, t.project_id, t.status, t.phase, t.reviewed_sha,
            t.assigned_runtime_id,
            (SELECT h.runtime_id
               FROM harness_runs h
              WHERE h.ticket_id = t.id
              ORDER BY h.started_at DESC
              LIMIT 1) AS run_runtime_id,
            (SELECT r.reviewer_agent
               FROM ticket_spec_reviews r
              WHERE r.ticket_id = t.id
              ORDER BY r.created_at DESC
              LIMIT 1) AS reviewer_agent,
            (SELECT a.estimator_agent
               FROM ticket_assessments a
              WHERE a.ticket_id = t.id
              ORDER BY a.created_at DESC
              LIMIT 1) AS estimator_agent
       FROM tickets t
      WHERE t.id = $1 AND t.deleted_at IS NULL`,
    [id]
  );
  if (!rows[0]) throw new NotFoundError('Ticket not found');
  return rows[0];
}

function assertActorSeparation(ticket, runtime, agentId) {
  const merger = String(runtime?.id ?? agentId ?? '').trim();
  if (!merger) {
    throw conflict('ACTOR_SEPARATION_FAILED', 'Merger runtime identity is missing', {
      missing: ['merger'],
    });
  }
  const identities = {
    implementer: [ticket.run_runtime_id, ticket.assigned_runtime_id]
      .filter((value) => value != null && String(value).trim() !== '')
      .map(String),
    reviewer: [ticket.reviewer_agent]
      .filter((value) => value != null && String(value).trim() !== '')
      .map(String),
    estimator: [ticket.estimator_agent]
      .filter((value) => value != null && String(value).trim() !== '')
      .map(String),
  };
  const missing = Object.entries(identities)
    .filter(([, values]) => values.length === 0)
    .map(([role]) => role);
  const shared = Object.entries(identities)
    .filter(([, values]) => values.includes(merger))
    .map(([role]) => role);
  if (missing.length > 0 || shared.length > 0) {
    const error = conflict(
      'ACTOR_SEPARATION_FAILED',
      'The merger must be a distinct actor from the implementer, reviewer and estimator',
      { missing, shared, merger }
    );
    if (missing.length === 0) error.message = 'The merger cannot merge its own work';
    throw error;
  }
}

function resolveDailyCap(policy) {
  const parsed = Number(policy.maxAutoMergesPerDay);
  // Fail closed on a missing/invalid policy value; 0 blocks all merges.
  let cap = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  if (policy && policy.templateEnabled === true) {
    // An opted-in template can only tighten the project daily cap, never
    // relax it; an unresolvable template fails closed to zero merges.
    try {
      const template = AutonomyRiskService.effectiveTemplateFromPolicy(policy).template;
      const templateCap = Number(template.dailyCap);
      cap = Number.isInteger(templateCap) && templateCap >= 0
        ? Math.min(cap, templateCap)
        : 0;
    } catch {
      cap = 0;
    }
  }
  return cap;
}

/**
 * fg-139 D3: atomically count today's auto-merges plus active/unreconciled
 * reservations and reserve one slot under a per-project advisory lock. The
 * reservation is linked to the merge_queue row and counts while the entry is
 * active or merged without its merged decision; queue request failures
 * reconcile conservatively against the queue and only proven pre-enqueue or
 * terminal failures release the unlinked slot.
 */
async function reserveDailyCap(policy, projectId, { ticketId, decisionId } = {}) {
  const project = Number(projectId);
  const ticket = Number(ticketId);
  if (!Number.isInteger(project) || project <= 0) {
    throw new ValidationError('projectId must be a positive integer');
  }
  if (!Number.isInteger(ticket) || ticket <= 0) {
    throw new ValidationError('ticketId must be a positive integer');
  }
  if (!decisionId) {
    throw new ValidationError('decisionId is required for the daily merge cap reservation');
  }
  const cap = resolveDailyCap(policy);
  if (cap <= 0) {
    throw conflict('AUTO_MERGE_QUOTA',
      `The daily auto-merge cap of ${cap} has been reached`,
      { cap, mergedToday: 0, merged: 0, activeReservations: 0 });
  }
  return transaction(async (client) => {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',
      [`autonomy-daily-cap:${project}`]
    );
    const countResult = await client.query(
      `SELECT
         (SELECT count(*)::int
            FROM autonomy_decisions ad
            JOIN tickets t ON t.id = ad.ticket_id
           WHERE t.project_id = $1
             AND ad.mode = 'auto_merge_low_risk'
             AND ad.decision = 'merged'
             AND ad.created_at >= date_trunc('day', NOW())) AS merged_today,
         (SELECT count(*)::int
            FROM (
              SELECT DISTINCT 'q:' || r.queue_id::text AS reservation_key
                FROM autonomy_merge_quota_reservations r
                JOIN merge_queue m ON m.id = r.queue_id
               WHERE r.project_id = $1
                 AND m.status IN ('queued', 'merging')
              UNION
              SELECT 'q:' || r.queue_id::text AS reservation_key
                FROM autonomy_merge_quota_reservations r
                JOIN merge_queue m ON m.id = r.queue_id
               WHERE r.project_id = $1
                 AND m.status = 'merged'
                 AND NOT EXISTS (
                   SELECT 1 FROM autonomy_decisions merged_ad
                    WHERE merged_ad.merge_queue_id = m.id
                      AND merged_ad.mode = 'auto_merge_low_risk'
                      AND merged_ad.decision = 'merged'
                 )
              UNION
              SELECT 'r:' || r.id::text AS reservation_key
                FROM autonomy_merge_quota_reservations r
               WHERE r.project_id = $1
                 AND r.queue_id IS NULL
                 AND r.reserved_at >= date_trunc('day', NOW())
            ) active) AS active_reservations`,
      [project]
    );
    const mergedToday = Number(countResult.rows?.[0]?.merged_today ?? 0);
    const activeReservations = Number(countResult.rows?.[0]?.active_reservations ?? 0);
    const used = mergedToday + activeReservations;
    if (used >= cap) {
      throw conflict('AUTO_MERGE_QUOTA',
        `The daily auto-merge cap of ${cap} has been reached`,
        { cap, mergedToday: used, merged: mergedToday, activeReservations });
    }
    const inserted = await client.query(
      `INSERT INTO autonomy_merge_quota_reservations
         (project_id, ticket_id, decision_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (decision_id) DO NOTHING
       RETURNING *`,
      [project, ticket, decisionId]
    );
    let row = inserted.rows?.[0] || null;
    if (!row) {
      const existing = await client.query(
        `SELECT * FROM autonomy_merge_quota_reservations
          WHERE decision_id = $1 LIMIT 1`,
        [decisionId]
      );
      row = existing.rows?.[0] || null;
    }
    if (!row) {
      throw conflict('AUTO_MERGE_QUOTA',
        'The daily auto-merge reservation could not be recorded',
        { cap, mergedToday: used, merged: mergedToday, activeReservations });
    }
    return {
      reservation: row,
      cap,
      mergedToday: used,
      merged: mergedToday,
      activeReservations,
    };
  });
}

async function linkDailyCapReservation(reservationId, queueId) {
  if (!reservationId || !queueId) return;
  // Idempotent retries may link two reservations to the same queue entry;
  // the active count is keyed by DISTINCT queue_id, so duplicates count once.
  await pool.query(
    `UPDATE autonomy_merge_quota_reservations
        SET queue_id = $2,
            linked_at = NOW()
      WHERE id = $1
        AND queue_id IS NULL`,
    [reservationId, queueId]
  );
}

async function releaseDailyCapReservation(reservationId) {
  if (!reservationId) return;
  await pool.query(
    `DELETE FROM autonomy_merge_quota_reservations
      WHERE id = $1 AND queue_id IS NULL`,
    [reservationId]
  );
}

/**
 * A thrown MergeQueueService.request may happen before enqueue or after an
 * active/merged queue row was created (for example a retryable processNext
 * failure). Never blindly release the slot: link it when a non-terminal or
 * merged row exists for this ticket/head, and only release when the lookup
 * proves no such still-counted row exists. If the lookup itself fails, leave
 * the unlinked reservation counted for the day (fail closed).
 */
async function reconcileFailedQueueRequestReservation({
  reservationId,
  projectId,
  ticketId,
  headSha,
}) {
  if (!reservationId) return;
  let queueEntry = null;
  let lookupFailed = false;
  try {
    const lookup = await pool.query(
      `SELECT id, status FROM merge_queue
        WHERE project_id = $1 AND ticket_id = $2
          AND ($3::text IS NULL OR head_sha = $3)
          AND status IN ('queued', 'merging', 'merged')
        ORDER BY enqueued_at DESC, id DESC
        LIMIT 1`,
      [Number(projectId), Number(ticketId), headSha || null]
    );
    queueEntry = lookup.rows?.[0] || null;
  } catch (error) {
    lookupFailed = true;
    logger.warn(`Auto-merge quota reservation reconciliation lookup failed: ${error.message}`);
  }
  if (lookupFailed) return;
  if (queueEntry?.id) {
    await linkDailyCapReservation(reservationId, queueEntry.id);
  } else {
    await releaseDailyCapReservation(reservationId);
  }
}

async function linkDecision(decisionId, queueId, mergeCommitSha) {
  if (!decisionId || !queueId) return;
  await pool.query(
    `UPDATE autonomy_decisions
        SET merge_queue_id = COALESCE(merge_queue_id, $2),
            merge_commit_sha = COALESCE(merge_commit_sha, $3)
      WHERE id = $1`,
    [decisionId, queueId, mergeCommitSha || null]
  );
}

async function recordMergedDecision({
  decisionId, runtimeId, reviewedSha, queueId, mergeCommitSha,
}) {
  if (!decisionId) return;
  await pool.query(
    `INSERT INTO autonomy_decisions
       (ticket_id, assessment_id, mode, decision, reasons, actor_type,
        actor_id, reviewed_sha, merge_queue_id, merge_commit_sha,
        policy_template, risk_tier, evidence_snapshot)
     SELECT ticket_id, assessment_id, 'auto_merge_low_risk', 'merged',
            '[]'::jsonb, 'agent', $2, $3, $4, $5,
            policy_template, risk_tier, evidence_snapshot
       FROM autonomy_decisions
      WHERE id = $1
        AND NOT EXISTS (
          SELECT 1 FROM autonomy_decisions
           WHERE mode = 'auto_merge_low_risk'
             AND decision = 'merged'
             AND merge_queue_id = $4
        )`,
    [decisionId, String(runtimeId ?? ''), reviewedSha || null, queueId || null, mergeCommitSha || null]
  );
}

/**
 * Request an auto-merge for a reviewed ticket through the fg-36 queue.
 * Any failed precondition throws a 4xx error and creates no queue entry.
 */
async function requestMerge({
  ticketId,
  expectedHeadSha = null,
  method = null,
  provider = null,
  priority = 0,
  runtime = null,
  agentId = null,
} = {}) {
  const ticket = await loadTicket(ticketId);
  if (!expectedHeadSha || String(expectedHeadSha).trim() === '') {
    throw new ValidationError('expectedHeadSha is required for an auto-merge');
  }
  if (!ticket.reviewed_sha || !sameSha(expectedHeadSha, ticket.reviewed_sha)) {
    throw conflict('HEAD_NOT_APPROVED',
      'expectedHeadSha must match the reviewed SHA for an auto-merge',
      { expectedHeadSha, reviewedSha: ticket.reviewed_sha || null });
  }
  if (ticket.phase !== 'human_approval' || ticket.status !== 'review') {
    throw conflict('TICKET_NOT_APPROVED',
      `Ticket must be in human_approval before an auto-merge (is ${ticket.status}/${ticket.phase})`,
      { status: ticket.status, phase: ticket.phase });
  }

  const policy = await AutonomyPolicyService.getProjectPolicy(ticket.project_id);
  if (policy.mode !== 'auto_merge_low_risk') {
    throw conflict('CANARY_NOT_ENABLED',
      `Project autonomy mode '${policy.mode}' does not allow the merger`,
      { mode: policy.mode });
  }
  const canary = await AutonomyPolicyService.canaryState(ticket.project_id);
  if (canary.killSwitch) {
    throw conflict('KILL_SWITCH', 'An autonomy kill switch is active');
  }
  if (!canary.keysAllowed?.auto_merge_low_risk) {
    throw conflict('CANARY_NOT_ENABLED',
      'The rollout stage, allowlist or evidence gate does not enable auto_merge_low_risk',
      {
        rolloutStage: canary.rolloutStage,
        allowlisted: canary.allowlisted,
        missingEvidence: canary.missingEvidence || [],
      });
  }
  if (canary.paused) {
    throw conflict('ROLLOUT_PAUSED', 'Autonomy rollout is paused for this project', {
      pauseReasons: canary.pauseReasons || [],
    });
  }
  if (!canary.allowed?.auto_merge_low_risk) {
    throw conflict('KILL_SWITCH', 'Auto-merge is disabled by the effective kill switch');
  }

  assertActorSeparation(ticket, runtime, agentId);

  const gate = await AutonomyGateService.decide(
    ticket.id,
    { finalDiff: true },
    { actorType: 'agent', actorId: runtime?.id ?? agentId ?? null }
  );
  const gateReasons = Array.isArray(gate.reasons) ? gate.reasons : [];
  if (gate.decision !== 'allow' || gateReasons.length > 0) {
    const codes = new Set(gateReasons.map((reason) => reason.code));
    let code = 'AUTO_MERGE_BLOCKED';
    if (codes.has('kill_switch')) code = 'KILL_SWITCH';
    else if (codes.has('canary_not_enabled')) code = 'CANARY_NOT_ENABLED';
    else if (['final_diff_unscored', 'diff_grew', 'diff_lines_grew']
      .some((finalCode) => codes.has(finalCode))) {
      code = 'FINAL_DIFF_BLOCKED';
    } else if (codes.size === 0) {
      code = 'FINAL_DIFF_BLOCKED';
    }
    throw conflict(code,
      'The final-diff re-score or a deterministic gate blocked the auto-merge',
      { decision: gate.decision, reasons: gateReasons });
  }
  if (!sameSha(gate.reviewedSha, ticket.reviewed_sha)) {
    throw conflict('FINAL_DIFF_BLOCKED',
      'The final-diff decision did not confirm the reviewed SHA',
      { reviewedSha: gate.reviewedSha || null });
  }

  const reservation = await reserveDailyCap(policy, ticket.project_id, {
    ticketId: ticket.id,
    decisionId: gate.decisionId,
  });
  const reservationId = reservation.reservation?.id || null;
  let result;
  try {
    result = await MergeQueueService.request(ticket.project_id, ticket.id, {
      method,
      expectedHeadSha: ticket.reviewed_sha,
      priority,
      provider,
      actorId: null,
      autonomyDecisionId: gate.decisionId || null,
    });
  } catch (error) {
    try {
      await reconcileFailedQueueRequestReservation({
        reservationId,
        projectId: ticket.project_id,
        ticketId: ticket.id,
        headSha: ticket.reviewed_sha,
      });
    } catch (reconcileError) {
      logger.warn(`Auto-merge quota reservation reconciliation failed: ${reconcileError.message}`);
    }
    throw error;
  }
  const entry = result.entry || null;
  if (entry?.id) {
    try {
      await linkDailyCapReservation(reservationId, entry.id);
    } catch (error) {
      logger.warn(`Auto-merge quota reservation link failed: ${error.message}`);
    }
  } else {
    try {
      await releaseDailyCapReservation(reservationId);
    } catch (error) {
      logger.warn(`Auto-merge quota reservation release failed: ${error.message}`);
    }
  }
  const queueId = entry?.id || null;
  const merge = result.merge || {};
  const mergeCommitSha = merge.mergeCommitSha || entry?.mergeCommitSha || null;
  const mergedNow = merge.merged === true || merge.alreadyMerged === true
    || entry?.status === 'merged';
  // The merge is already committed; audit-linking failures must not turn a
  // successful merge into a 500. The queue hook also links queued entries.
  try {
    await linkDecision(gate.decisionId, queueId, mergeCommitSha);
  } catch (error) {
    logger.warn(`Auto-merge decision link failed: ${error.message}`);
  }
  if (mergedNow) {
    try {
      await recordMergedDecision({
        decisionId: gate.decisionId,
        runtimeId: runtime?.id ?? agentId,
        reviewedSha: ticket.reviewed_sha,
        queueId,
        mergeCommitSha,
      });
    } catch (error) {
      logger.warn(`Auto-merge merged audit failed: ${error.message}`);
    }
  }
  if (policy.templateEnabled === true && gate.decisionId && mergedNow) {
    try {
      await AutonomySamplingService.maybeCreateSampleForDecision({
        decisionId: gate.decisionId,
        projectId: ticket.project_id,
        ticketId: ticket.id,
        policy,
        decision: 'merged',
        risk: gate.risk || null,
        evidenceInputs: {
          decision: {
            id: gate.decisionId,
            mode: policy.mode,
            decision: 'merged',
            reasons: gateReasons,
            reviewed_sha: ticket.reviewed_sha,
            reviewedSha: ticket.reviewed_sha,
          },
          risk: gate.risk || null,
          assessment: gate.assessment || null,
          attestation: gate.attestation || null,
          checks: gate.evidenceSummary?.checks || null,
          diff: gate.evidenceSummary?.diff || null,
          merge: {
            queueId,
            mergeCommitSha,
            reviewedSha: ticket.reviewed_sha,
            provider: entry?.provider || provider || null,
          },
          verification: result.verification || null,
        },
        actorType: 'agent',
        actorId: runtime?.id ?? agentId ?? null,
      });
    } catch (error) {
      logger.warn(`Auto-merge sample selection failed for decision ${gate.decisionId}: ${error.message}`);
    }
  }
  return {
    ...result,
    autonomy: {
      decisionId: gate.decisionId || null,
      reviewedSha: ticket.reviewed_sha,
      merged: mergedNow,
      queueEntryId: queueId,
    },
  };
}

module.exports = {
  requestMerge,
  loadTicket,
  assertActorSeparation,
  resolveDailyCap,
  reserveDailyCap,
  linkDailyCapReservation,
  releaseDailyCapReservation,
  reconcileFailedQueueRequestReservation,
  conflict,
  sameSha,
};
