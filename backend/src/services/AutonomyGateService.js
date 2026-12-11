const { pool } = require('../db');
const { NotFoundError, ValidationError } = require('../errors/HttpError');
const AutonomyPolicyService = require('./AutonomyPolicyService');
const SpecReviewService = require('./SpecReviewService');
const AssessmentService = require('./AssessmentService');
const TicketReadinessService = require('./TicketReadinessService');
const RequirementTraceService = require('./RequirementTraceService');

/**
 * fg-52 core: deterministic autonomy gates and the shadow decision.
 *
 * The first delivery never merges and never approves. It records `would_merge`
 * or `downgraded` for shadow projects; `off` remains human-only. Deterministic
 * gates win over a favourable assessment; a model cannot waive them.
 */

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function finiteNonNegative(value, field) {
  if (value == null) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ValidationError(`${field} must be a finite non-negative number`);
  }
  return parsed;
}

function stringList(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new ValidationError(`${field} must be an array`);
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ValidationError(`${field}[${index}] must be a non-empty path`);
    }
    return item.trim();
  }).slice(0, 1000);
}

async function ticketContext(ticketId) {
  const id = positiveId(ticketId, 'ticketId');
  const { rows } = await pool.query(
    `SELECT t.id, t.project_id, t.status, t.phase, t.reviewed_sha
       FROM tickets t
      WHERE t.id = $1 AND t.deleted_at IS NULL`,
    [id]
  );
  if (!rows[0]) throw new NotFoundError('Ticket not found');
  return rows[0];
}

function evaluateReadiness(readiness) {
  if (!readiness) return { ok: false, reason: 'readiness_missing' };
  if (readiness.ready === true) return { ok: true };
  return {
    ok: false,
    reason: 'readiness_blocked',
    issues: readiness.issues || readiness.codes || [],
  };
}

function evaluateTraceability(trace) {
  if (!trace || !trace.counts || !trace.evidenceSha
      || !Array.isArray(trace.requirements) || trace.requirements.length === 0) {
    return { ok: false, reason: 'traceability_missing' };
  }
  if ((trace.counts.missing || 0) > 0 || (trace.counts.partial || 0) > 0) {
    return { ok: false, reason: 'traceability_blocked', counts: trace.counts };
  }
  return { ok: true, counts: trace.counts };
}

async function decide(ticketId, input = {}, {
  actorType = 'system',
  actorId = null,
} = {}) {
  const ticket = await ticketContext(ticketId);
  const policy = await AutonomyPolicyService.getProjectPolicy(ticket.project_id);
  const kill = await AutonomyPolicyService.killSwitchState(ticket.project_id);
  const reasons = [];
  const paths = stringList(input.paths, 'paths');

  let revision = null;
  let review = null;
  let assessment = null;
  let readiness = null;
  let traceability = null;

  if (policy.mode === 'off') {
    reasons.push({ code: 'mode_off', message: 'The project autonomy tier is off' });
  }
  if (kill.active) {
    reasons.push({ code: 'kill_switch', message: 'A project or global kill switch is active' });
  }
  const pathHits = AutonomyPolicyService.classifyPaths(
    paths, policy.additionalDenyPaths);
  for (const hit of pathHits) {
    reasons.push({
      code: hit.source === 'baseline' ? 'baseline_path' : 'project_deny_path',
      message: `${hit.path} is ${hit.category} and always requires a human`,
      path: hit.path,
      category: hit.category,
    });
  }

  try {
    revision = await SpecReviewService.currentRevision(ticket.id);
    review = await SpecReviewService.latestReview(ticket.id, revision);
    if (!review || review.verdict !== 'approve') {
      reasons.push({
        code: 'spec_review_missing',
        message: 'The current spec has no approved review',
      });
    }
  } catch (error) {
    if (error instanceof ValidationError && /no planning spec/.test(error.message)) {
      reasons.push({ code: 'spec_missing', message: error.message });
    } else {
      throw error;
    }
  }

  if (revision) {
    assessment = await AssessmentService.latestAssessment(ticket.id, revision);
    if (!assessment) {
      reasons.push({
        code: 'assessment_missing',
        message: 'The current spec has no assessment',
      });
    } else {
      if (Number(assessment.confidence) < policy.minConfidence) {
        reasons.push({
          code: 'low_confidence',
          message: `confidence ${assessment.confidence} is below ${policy.minConfidence}`,
        });
      }
      if (Number(assessment.effort) > policy.maxEffort) {
        reasons.push({
          code: 'effort_above_limit',
          message: `effort ${assessment.effort} exceeds ${policy.maxEffort}`,
        });
      }
      if (Number(assessment.risk) > policy.maxRisk) {
        reasons.push({
          code: 'risk_above_limit',
          message: `risk ${assessment.risk} exceeds ${policy.maxRisk}`,
        });
      }
      if ((assessment.missing_info || []).length > 0) {
        reasons.push({
          code: 'missing_information',
          message: 'The assessment records missing information',
          missingInfo: assessment.missing_info,
        });
      }
    }
  }

  const changedFiles = finiteNonNegative(input.changedFiles, 'changedFiles');
  const changedLines = finiteNonNegative(input.changedLines, 'changedLines');
  if (changedFiles != null && changedFiles > policy.maxFiles) {
    reasons.push({
      code: 'too_many_files',
      message: `${changedFiles} files exceeds ${policy.maxFiles}`,
    });
  }
  if (changedLines != null && changedLines > policy.maxChangedLines) {
    reasons.push({
      code: 'too_many_lines',
      message: `${changedLines} changed lines exceeds ${policy.maxChangedLines}`,
    });
  }
  if (input.ciGreen === false) {
    reasons.push({ code: 'ci_failed', message: 'CI is not green' });
  }
  if (policy.requireTests && input.testsChanged === false) {
    reasons.push({ code: 'tests_missing', message: 'No tests were changed' });
  }

  try {
    readiness = await TicketReadinessService.getReadiness(ticket.id);
    const readinessResult = evaluateReadiness(readiness);
    if (!readinessResult.ok) {
      reasons.push({
        code: readinessResult.reason,
        message: 'The ticket is not ready for execution',
        issues: readinessResult.issues,
      });
    }
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    reasons.push({ code: 'readiness_error', message: error.message });
  }

  try {
    traceability = await RequirementTraceService.getLatest(ticket.id);
    const traceResult = evaluateTraceability(traceability);
    if (!traceResult.ok) {
      reasons.push({
        code: traceResult.reason,
        message: 'Requirement traceability is incomplete',
        counts: traceResult.counts,
      });
    }
  } catch (error) {
    reasons.push({ code: 'traceability_error', message: error.message });
  }

  let decision;
  if (policy.mode === 'off') {
    decision = 'human';
  } else if (policy.mode === 'shadow') {
    decision = reasons.length === 0 ? 'would_merge' : 'downgraded';
  } else {
    reasons.push({
      code: 'mode_not_enabled',
      message: `mode '${policy.mode}' is not enabled in the first delivery`,
    });
    decision = 'human';
  }

  const { rows } = await pool.query(
    `INSERT INTO autonomy_decisions
       (ticket_id, assessment_id, mode, decision, reasons,
        actor_type, actor_id, reviewed_sha)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
     RETURNING *`,
    [
      ticket.id,
      assessment ? assessment.id : null,
      policy.mode,
      decision,
      JSON.stringify(reasons),
      actorType,
      actorId == null ? null : String(actorId),
      ticket.reviewed_sha || null,
    ]
  );

  return {
    ticketId: ticket.id,
    projectId: ticket.project_id,
    mode: policy.mode,
    decision,
    reasons,
    specRevision: revision,
    review,
    assessment,
    readiness: readiness
      ? { ready: readiness.ready === true, issues: readiness.issues || [] }
      : null,
    traceability: traceability
      ? { counts: traceability.counts, evidenceSha: traceability.evidenceSha }
      : null,
    baselineHits: pathHits.filter((hit) => hit.source === 'baseline'),
    projectHits: pathHits.filter((hit) => hit.source === 'project'),
    policy,
    decisionId: rows[0].id,
  };
}

async function listDecisions(ticketId, { limit = 20 } = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const parsed = Number(limit);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ValidationError('limit must be between 1 and 100');
  }
  const { rows } = await pool.query(
    `SELECT * FROM autonomy_decisions
      WHERE ticket_id = $1
      ORDER BY created_at DESC
      LIMIT $2`,
    [id, parsed]
  );
  return rows;
}

async function veto(ticketId, { reason = null } = {}, {
  actorType = 'human',
  actorId = null,
} = {}) {
  const ticket = await ticketContext(ticketId);
  const policy = await AutonomyPolicyService.getProjectPolicy(ticket.project_id);
  const { rows } = await pool.query(
    `INSERT INTO autonomy_decisions
       (ticket_id, mode, decision, reasons, actor_type, actor_id, reviewed_sha)
     VALUES ($1, $2, 'vetoed', $3::jsonb, $4, $5, $6)
     RETURNING *`,
    [
      ticket.id,
      policy.mode,
      JSON.stringify([{
        code: 'human_veto',
        message: reason || 'A human vetoed autonomy for this ticket',
      }]),
      actorType,
      actorId == null ? null : String(actorId),
      ticket.reviewed_sha || null,
    ]
  );
  return rows[0];
}

module.exports = {
  decide,
  listDecisions,
  veto,
  evaluateReadiness,
  evaluateTraceability,
};
