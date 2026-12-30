const { pool } = require('../db');
const { NotFoundError, ValidationError } = require('../errors/HttpError');
const logger = require('../utils/logger');
const AutonomyPolicyService = require('./AutonomyPolicyService');
const AutonomyRiskService = require('./AutonomyRiskService');
const AutonomySamplingService = require('./AutonomySamplingService');
const SpecReviewService = require('./SpecReviewService');
const AssessmentService = require('./AssessmentService');
const TicketReadinessService = require('./TicketReadinessService');
const RequirementTraceService = require('./RequirementTraceService');
const GitProjectService = require('./GitProjectService');
const CiIntegrationService = require('./CiIntegrationService');
const ReviewGateService = require('./ReviewGateService');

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

function testFile(path) {
  const value = String(path || '').toLowerCase();
  return /(^|\/)(__tests__|tests?|spec)\//.test(value)
    || /\.(test|spec)\.[^.]+$/.test(value);
}

/**
 * Derive the review evidence from the provider, not from the caller. A
 * missing diff, check state or reviewed SHA fails closed; the caller cannot
 * hide a baseline path or assert a green CI.
 */
async function collectEvidence(ticket, reviewedSha = null) {
  const diff = await GitProjectService.getReviewDiff(ticket.project_id, ticket.id);
  const files = Array.isArray(diff?.files) ? diff.files : [];
  if (files.length === 0) {
    return { unavailable: 'diff_empty' };
  }
  const paths = files.map((file) => file.filename || file.path).filter(Boolean);
  const changedLines = files.reduce((total, file) => {
    const value = Number(file.changes);
    if (Number.isFinite(value) && value >= 0) return total + value;
    const additions = Number(file.additions) || 0;
    const deletions = Number(file.deletions) || 0;
    return total + additions + deletions;
  }, 0);
  let checks = null;
  try {
    checks = await GitProjectService.getReviewChecks(ticket.project_id, ticket.id);
  } catch (error) {
    return {
      unavailable: 'checks_unavailable',
      detail: error.message,
    };
  }
  let jenkins = null;
  try {
    jenkins = await CiIntegrationService.getCheckEvidence(
      ticket.project_id, ticket.id,
      { headSha: reviewedSha || ticket.reviewed_sha || checks?.headSha || null }
    );
  } catch (error) {
    if (CiIntegrationService.featureEnabled()) {
      return {
        unavailable: 'checks_unavailable',
        detail: error.message,
      };
    }
  }
  const providerState = checks?.state || null;
  let ciState = providerState;
  let checksList = checks?.checks || [];
  if (jenkins && jenkins.check) {
    // Keep optional Jenkins checks discoverable by named project required
    // gates, but only let required checks affect the aggregate CI state.
    checksList = [...checksList, jenkins.check];
    if (jenkins.required) {
      if (providerState === 'failure' || jenkins.check.state === 'failure') {
        ciState = 'failure';
      } else if (providerState === 'pending' || jenkins.check.state === 'pending') {
        ciState = 'pending';
      } else if (providerState === 'success' && jenkins.check.state === 'success') {
        ciState = 'success';
      } else {
        ciState = providerState || jenkins.check.state || 'none';
      }
    }
  }
  const testFiles = files.filter((file) => testFile(file.filename || file.path));
  return {
    paths,
    changedFiles: files.length,
    changedLines,
    testsChanged: testFiles.some((file) => file.status !== 'removed'),
    testsDeleted: testFiles.some((file) => file.status === 'removed'),
    ciState,
    headSha: checks?.headSha || null,
    checks: checksList,
    jenkins: jenkins ? {
      checkName: jenkins.checkName,
      requiredCheck: jenkins.requiredCheck,
      required: jenkins.required,
      check: jenkins.check,
    } : null,
  };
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

function evaluateTraceability(trace, reviewedSha = null) {
  if (!trace || !trace.counts || !trace.evidenceSha
      || !Array.isArray(trace.requirements) || trace.requirements.length === 0) {
    return { ok: false, reason: 'traceability_missing' };
  }
  if (trace.capped === true) {
    return { ok: false, reason: 'traceability_capped', counts: trace.counts };
  }
  if (trace.parseFailed === true || (Array.isArray(trace.errors) && trace.errors.length > 0)) {
    return {
      ok: false,
      reason: 'traceability_parse_failed',
      counts: trace.counts,
      errors: trace.errors || [],
    };
  }
  if ((trace.counts.missing || 0) > 0 || (trace.counts.partial || 0) > 0
      || (trace.counts.waived || 0) > 0) {
    return { ok: false, reason: 'traceability_blocked', counts: trace.counts };
  }
  if (!reviewedSha
      || String(trace.evidenceSha).toLowerCase() !== String(reviewedSha).toLowerCase()) {
    return {
      ok: false,
      reason: 'traceability_sha_mismatch',
      counts: trace.counts,
      evidenceSha: trace.evidenceSha,
      reviewedSha,
    };
  }
  return { ok: true, counts: trace.counts };
}

/**
 * D11: compare the actual diff with the estimate signals. A larger file/line
 * diff downgrades the decision; sensitive category hits are already handled by
 * the unconditional baseline before this runs. An assessment without a valid
 * `signals.files` cannot be final-scored and fails closed.
 */
function finalDiffReasons(evidence, assessment) {
  const reasons = [];
  if (!evidence || evidence.unavailable || !assessment) return reasons;
  const signals = assessment.signals || {};
  const valid = (value) => typeof value === 'number'
    && Number.isFinite(value) && value >= 0;

  const files = signals.files;
  if (!valid(files)) {
    reasons.push({
      code: 'final_diff_unscored',
      message: 'assessment signals.files is missing or invalid',
    });
  } else {
    const allowance = Math.max(files + 2, Math.ceil(files * 1.5));
    if (evidence.changedFiles > allowance) {
      reasons.push({
        code: 'diff_grew',
        message: `diff has ${evidence.changedFiles} files; estimate declared ${files}`,
      });
    }
  }

  const lines = signals.lines;
  if (lines != null && !valid(lines)) {
    reasons.push({
      code: 'final_diff_unscored',
      message: 'assessment signals.lines is invalid',
    });
  } else if (valid(lines)) {
    const allowance = Math.max(lines + 20, Math.ceil(lines * 1.5));
    if (evidence.changedLines > allowance) {
      reasons.push({
        code: 'diff_lines_grew',
        message: `diff has ${evidence.changedLines} changed lines; estimate declared ${lines}`,
      });
    }
  }
  return reasons;
}

async function decide(ticketId, input = {}, {
  actorType = 'system',
  actorId = null,
  reviewedSha = null,
} = {}) {
  const ticket = await ticketContext(ticketId);
  // A reviewer approval can carry the completed attempt's reviewed SHA even
  // when the ticket cache has not been populated yet (first review). Use the
  // explicit attempt SHA when supplied; every gate evaluates that same head.
  const resolvedReviewedSha = reviewedSha != null && String(reviewedSha).trim() !== ''
    ? String(reviewedSha).trim()
    : (ticket.reviewed_sha || null);
  const policy = await AutonomyPolicyService.getProjectPolicy(ticket.project_id);
  const canaryMode = policy.mode === 'auto_approve' || policy.mode === 'auto_merge_low_risk';
  const kill = await AutonomyPolicyService.killSwitchState(ticket.project_id);
  const reasons = [];
  const veto = await pool.query(
    `SELECT 1
       FROM autonomy_decisions
      WHERE ticket_id = $1
        AND decision = 'vetoed'
        AND (reviewed_sha IS NULL OR reviewed_sha = $2 OR $2 IS NULL)
      ORDER BY created_at DESC
      LIMIT 1`,
    [ticket.id, resolvedReviewedSha]
  );
  if (veto.rows[0]) {
    reasons.push({
      code: 'human_veto',
      message: 'A human vetoed autonomy for this ticket/revision',
    });
  }
  let evidence = null;
  try {
    evidence = await collectEvidence(ticket, resolvedReviewedSha);
  } catch (error) {
    evidence = { unavailable: 'diff_unavailable', detail: error.message };
  }
  const paths = evidence?.paths || [];
  const pathHits = AutonomyPolicyService.classifyPaths(
    paths, policy.additionalDenyPaths);

  let revision = null;
  let review = null;
  let assessment = null;
  let readiness = null;
  let traceability = null;
  let traceResult = null;

  if (policy.mode === 'off') {
    reasons.push({ code: 'mode_off', message: 'The project autonomy tier is off' });
  }
  if (kill.active) {
    reasons.push({ code: 'kill_switch', message: 'A project or global kill switch is active' });
  }
  const allowedPhase = ticket.phase === 'review'
    || (canaryMode && ticket.phase === 'human_approval');
  if (ticket.status !== 'review' || !allowedPhase) {
    reasons.push({
      code: 'ticket_not_in_review',
      message: `ticket is ${ticket.status}/${ticket.phase}, not review/review`
        + (canaryMode ? ' or review/human_approval' : ''),
    });
  }
  if (evidence?.unavailable) {
    reasons.push({
      code: evidence.unavailable,
      message: evidence.detail || 'Review evidence is unavailable',
    });
  }
  for (const hit of pathHits) {
    reasons.push({
      code: hit.source === 'baseline' ? 'baseline_path' : 'project_deny_path',
      message: `${hit.path} is ${hit.category} and always requires a human`,
      path: hit.path,
      category: hit.category,
    });
  }
  if (!resolvedReviewedSha) {
    reasons.push({
      code: 'reviewed_sha_missing',
      message: 'The ticket has no reviewed SHA',
    });
  } else if (evidence?.headSha
      && String(evidence.headSha).toLowerCase()
        !== String(resolvedReviewedSha).toLowerCase()) {
    reasons.push({
      code: 'reviewed_sha_mismatch',
      message: `review head ${evidence.headSha} does not match the reviewed SHA ${resolvedReviewedSha}`,
    });
  }
  if (evidence && !evidence.unavailable) {
    if (evidence.ciState !== 'success') {
      reasons.push({
        code: 'ci_not_green',
        message: `review checks state is ${evidence.ciState || 'missing'}`,
      });
    }
    if (evidence.testsDeleted) {
      reasons.push({
        code: 'tests_deleted',
        message: 'The diff deletes a test file',
      });
    }
    if ((policy.requireTests ?? policy.require_tests) !== false
        && !evidence.testsChanged) {
      reasons.push({
        code: 'tests_missing',
        message: 'The diff adds or modifies no test files',
      });
    }
    const requiredGates = Array.isArray(policy.additionalRequiredGates)
      ? policy.additionalRequiredGates
      : [];
    if (requiredGates.length > 0) {
      const checksByName = new Map();
      for (const check of Array.isArray(evidence.checks) ? evidence.checks : []) {
        const name = String(check?.name || check?.context || '').trim().toLowerCase();
        if (!name) continue;
        const list = checksByName.get(name) || [];
        list.push(check);
        checksByName.set(name, list);
      }
      for (const gateName of requiredGates) {
        const normalized = String(gateName || '').trim().toLowerCase();
        if (!normalized) continue;
        const matches = checksByName.get(normalized) || [];
        if (matches.length === 0) {
          reasons.push({
            code: 'required_gate_missing',
            message: `Required project gate '${gateName}' was not reported`,
            gate: gateName,
          });
          continue;
        }
        const failed = matches.find((check) => (
          String(check.state || '').trim().toLowerCase() !== 'success'
        ));
        if (failed) {
          reasons.push({
            code: 'required_gate_failed',
            message: `Required project gate '${gateName}' is ${failed.state || 'not successful'}`,
            gate: gateName,
          });
        }
      }
    }
  }

  try {
    revision = await SpecReviewService.currentRevision(ticket.id);
    review = await SpecReviewService.latestReview(ticket.id, revision);
    if (!review || review.verdict !== 'approve') {
      reasons.push({
        code: 'spec_review_missing',
        message: 'The current spec has no approved review',
      });
    } else if ((review.findings || []).some(
      (finding) => finding && finding.severity === 'blocking')) {
      reasons.push({
        code: 'spec_review_blocking',
        message: 'The approved review still contains blocking findings',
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

  if (input.finalDiff === true) {
    reasons.push(...finalDiffReasons(evidence, assessment));
  }

  if (evidence && !evidence.unavailable) {
    if (evidence.changedFiles > policy.maxFiles) {
      reasons.push({
        code: 'too_many_files',
        message: `${evidence.changedFiles} files exceeds ${policy.maxFiles}`,
      });
    }
    if (evidence.changedLines > policy.maxChangedLines) {
      reasons.push({
        code: 'too_many_lines',
        message: `${evidence.changedLines} changed lines exceeds ${policy.maxChangedLines}`,
      });
    }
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
    traceResult = evaluateTraceability(traceability, resolvedReviewedSha);
    if (!traceResult.ok) {
      reasons.push({
        code: traceResult.reason,
        message: 'Requirement traceability is incomplete or not at the reviewed SHA',
        counts: traceResult.counts,
        evidenceSha: traceResult.evidenceSha,
        reviewedSha: traceResult.reviewedSha,
      });
    }
  } catch (error) {
    reasons.push({ code: 'traceability_error', message: error.message });
  }

  let canaryKeysOk = true;
  if (canaryMode) {
    const state = await AutonomyPolicyService.canaryState(ticket.project_id);
    const key = policy.mode === 'auto_approve' ? 'auto_approve' : 'auto_merge_low_risk';
    const rolloutPaused = Boolean(state.paused)
      || Boolean(state.keysAllowed?.[key] && state.allowed?.[key] === false && !state.killSwitch);
    canaryKeysOk = Boolean(state.keysAllowed && state.keysAllowed[key] && !rolloutPaused);
    if (!canaryKeysOk) {
      reasons.push({
        code: rolloutPaused ? 'rollout_paused' : 'canary_not_enabled',
        message: rolloutPaused
          ? 'Autonomy rollout is paused by a pause marker or deterministic trigger'
          : `mode '${policy.mode}' is disabled by the rollout stage, allowlist or evidence gate`,
      });
    }
  }

  const templateEnabled = Boolean(policy.templateEnabled ?? policy.template_enabled);
  let risk = null;
  let attestation = null;
  if (templateEnabled) {
    try {
      attestation = await ReviewGateService.evaluate(
        ticket.project_id, ticket.id, resolvedReviewedSha
      );
    } catch (error) {
      attestation = {
        state: 'blocked',
        approved: false,
        reason: 'attestation_unavailable',
        detail: error.message,
      };
    }
    risk = AutonomyRiskService.classify({
      policy,
      mode: policy.mode,
      templateEnabled: true,
      template: policy.policyTemplate || policy.policy_template,
      sampleRate: policy.sampleRate ?? policy.sample_rate ?? undefined,
      assessment: assessment ? {
        ...assessment,
        effort: Number(assessment.effort),
        risk: Number(assessment.risk),
        confidence: Number(assessment.confidence),
        band: assessment.band,
        missingInfo: assessment.missing_info || [],
      } : null,
      diff: evidence && !evidence.unavailable ? {
        files: (evidence.paths || []).map((filename) => ({ filename })),
        paths: evidence.paths || [],
        changedFiles: evidence.changedFiles,
        changedLines: evidence.changedLines,
        testsChanged: evidence.testsChanged,
        testsDeleted: evidence.testsDeleted,
        newDependencies: 0,
      } : null,
      checks: evidence && !evidence.unavailable ? {
        state: evidence.ciState,
        headSha: evidence.headSha,
        requiredChecksOk: evidence.ciState === 'success',
      } : null,
      attestation,
      traceability: traceResult,
      reviewedSha: resolvedReviewedSha,
    });
    const explanations = new Set([
      'risk_low', 'risk_medium', 'risk_high', 'risk_critical', 'diff_medium',
    ]);
    const existingCodes = new Set(reasons.map((reason) => reason.code));
    for (const reason of risk.reasons) {
      if (explanations.has(reason.code)) continue;
      if (existingCodes.has(reason.code)) continue;
      reasons.push({
        code: reason.code,
        message: reason.detail,
        riskTier: risk.tier,
      });
      existingCodes.add(reason.code);
    }
    if (!risk.eligible && !existingCodes.has('risk_tier_blocked')) {
      reasons.push({
        code: 'risk_tier_blocked',
        message: `Risk tier ${risk.tier} is not eligible for template ${risk.template} `
          + `(effective action ${risk.allowedAction})`,
        riskTier: risk.tier,
      });
    }
    if (risk.eligible
        && ['auto_approve', 'auto_merge_low_risk'].includes(policy.mode)
        && (AutonomyRiskService.ACTION_RANK[risk.allowedAction] || 0)
          < (AutonomyRiskService.ACTION_RANK[policy.mode] || 0)) {
      reasons.push({
        code: 'template_action_capped',
        message: `Template ${risk.template} allows ${risk.allowedAction}, not ${policy.mode}`,
        riskTier: risk.tier,
      });
    }
  }

  let decision;
  if (policy.mode === 'off') {
    decision = 'human';
  } else if (policy.mode === 'shadow') {
    decision = reasons.length === 0 ? 'would_merge' : 'downgraded';
  } else if (canaryMode) {
    if (!canaryKeysOk) {
      decision = 'human';
    } else if (reasons.length === 0) {
      decision = policy.mode === 'auto_approve' ? 'auto_approve' : 'allow';
    } else {
      decision = 'downgraded';
    }
  } else {
    reasons.push({
      code: 'mode_not_enabled',
      message: `mode '${policy.mode}' is not enabled`,
    });
    decision = 'human';
  }

  const evidenceSnapshot = templateEnabled && risk
    ? AutonomySamplingService.buildEvidenceSnapshot({
      projectId: ticket.project_id,
      ticketId: ticket.id,
      decision: {
        mode: policy.mode,
        decision,
        reasons,
        reviewed_sha: resolvedReviewedSha,
        reviewedSha: resolvedReviewedSha,
      },
      risk,
      assessment,
      attestation,
      checks: evidence && !evidence.unavailable ? {
        state: evidence.ciState,
        headSha: evidence.headSha,
        requiredChecksOk: evidence.ciState === 'success',
      } : null,
      diff: evidence && !evidence.unavailable ? {
        files: (evidence.paths || []).map((filename) => ({ filename })),
        paths: evidence.paths || [],
        changedFiles: evidence.changedFiles,
        changedLines: evidence.changedLines,
        testsChanged: evidence.testsChanged,
        testsDeleted: evidence.testsDeleted,
      } : null,
    })
    : null;
  const { rows } = await pool.query(
    `INSERT INTO autonomy_decisions
       (ticket_id, assessment_id, mode, decision, reasons,
        actor_type, actor_id, reviewed_sha, policy_template, risk_tier,
        evidence_snapshot)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11::jsonb)
     RETURNING *`,
    [
      ticket.id,
      assessment ? assessment.id : null,
      policy.mode,
      decision,
      JSON.stringify(reasons),
      actorType,
      actorId == null ? null : String(actorId),
      resolvedReviewedSha,
      risk ? risk.template : (policy.policyTemplate || policy.policy_template || null),
      risk ? risk.tier : null,
      evidenceSnapshot ? JSON.stringify(evidenceSnapshot) : null,
    ]
  );
  if (templateEnabled && decision === 'auto_approve') {
    try {
      await AutonomySamplingService.maybeCreateSampleForDecision({
        decisionId: rows[0].id,
        projectId: ticket.project_id,
        ticketId: ticket.id,
        policy,
        decision,
        risk,
        evidenceInputs: {
          decision: {
            id: rows[0].id,
            mode: policy.mode,
            decision,
            reasons,
            reviewed_sha: resolvedReviewedSha,
            reviewedSha: resolvedReviewedSha,
          },
          risk,
          assessment,
          attestation,
          checks: evidence && !evidence.unavailable ? {
            state: evidence.ciState,
            headSha: evidence.headSha,
          } : null,
          diff: evidence && !evidence.unavailable ? evidence : null,
        },
        actorType,
        actorId,
      });
    } catch (error) {
      logger.warn(`Autonomy sample selection failed for decision ${rows[0].id}: ${error.message}`);
    }
  }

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
    risk,
    attestation,
    evidenceSummary: evidence && !evidence.unavailable ? {
      checks: {
        state: evidence.ciState,
        headSha: evidence.headSha,
        requiredChecksOk: evidence.ciState === 'success',
      },
      diff: {
        changedFiles: evidence.changedFiles,
        changedLines: evidence.changedLines,
        testsChanged: evidence.testsChanged,
        testsDeleted: evidence.testsDeleted,
        paths: evidence.paths,
      },
    } : null,
    reviewedSha: resolvedReviewedSha,
    decisionId: rows[0].id,
  };
}

/**
 * fg-139: gate the reviewer-agent transition into `human_approval` for the
 * canary tiers. `off`/`shadow` keep the existing harness approval flow; for
 * `auto_approve`/`auto_merge_low_risk` the backend records the autonomy
 * decision first and only allows the automatic transition when the canary
 * keys and deterministic gates produce directly then approve it. A failed gate
 * leaves the ticket in `review` for human approval.
 */
async function reviewApprovalGate(ticketId, {
  actorType = 'agent',
  actorId = null,
  reviewedSha = null,
} = {}) {
  const ticket = await ticketContext(ticketId);
  const policy = await AutonomyPolicyService.getProjectPolicy(ticket.project_id);
  if (policy.mode !== 'auto_approve' && policy.mode !== 'auto_merge_low_risk') {
    return { applies: false };
  }
  const result = await decide(ticketId, {}, { actorType, actorId, reviewedSha });
  const approved = result.decision === 'auto_approve' || result.decision === 'allow';
  return {
    applies: true,
    approved,
    decision: result.decision,
    reasons: result.reasons,
    decisionId: result.decisionId,
    reviewedSha: result.reviewedSha,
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
  reviewApprovalGate,
  finalDiffReasons,
  listDecisions,
  veto,
  evaluateReadiness,
  evaluateTraceability,
};
