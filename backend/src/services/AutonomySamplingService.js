const crypto = require('crypto');
const { pool, transaction } = require('../db');
const AutonomyRiskService = require('./AutonomyRiskService');
const AutonomyRolloutService = require('./AutonomyRolloutService');
const { redactPayload, redactText } = require('../utils/harnessRedaction');
const logger = require('../utils/logger');
const {
  ValidationError,
  NotFoundError,
  ConflictError,
  ForbiddenError,
} = require('../errors/HttpError');

/**
 * fg-156: deterministic human audit sampling and confirm/veto handoff.
 *
 * Selection is a reproducible hash of decision id + configured salt + policy
 * template + risk tier + rate bucket, bounded by the persisted rate. Sample
 * rows are immutable except the single pending -> confirmed/vetoed/expired
 * transition; evidence packets are curated/redacted and never contain prompts,
 * tokens or raw provider output.
 */

const DEFAULT_SALT = 'vibecode-autonomy-sample-v1';
const MAX_RATIONALE_CHARS = 2000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const AUTO_DECISIONS = new Set(['auto_approve', 'allow', 'merged']);

function sampleTtlDays() {
  const raw = Number(process.env.AUTONOMY_SAMPLE_TTL_DAYS);
  return Number.isInteger(raw) && raw >= 1 && raw <= 365 ? raw : 14;
}

function sampleSalt() {
  const raw = process.env.AUTONOMY_SAMPLE_SALT;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_SALT;
}

function validRate(value) {
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new ValidationError('sampleRate must be between 0 and 100');
  }
  return Math.round(rate * 100) / 100;
}

function selectionHashFor({
  decisionId,
  salt = sampleSalt(),
  policyTemplate = 'conservative',
  riskTier = 'low',
  sampleRate = 0,
}) {
  if (!decisionId || String(decisionId).trim() === '') {
    throw new ValidationError('decisionId is required');
  }
  const rate = validRate(sampleRate);
  return crypto
    .createHash('sha256')
    .update(`${String(decisionId)}|${String(salt)}|${String(policyTemplate)}|${String(riskTier)}|${rate}`)
    .digest('hex');
}

function selectSample({
  decisionId,
  sampleRate = 0,
  salt = sampleSalt(),
  policyTemplate = 'conservative',
  riskTier = 'low',
  forceAll = false,
} = {}) {
  const configuredRate = validRate(sampleRate);
  const effectiveRate = forceAll ? 100 : configuredRate;
  const hash = selectionHashFor({
    decisionId,
    salt,
    policyTemplate,
    riskTier,
    sampleRate: effectiveRate,
  });
  const bucket = parseInt(hash.slice(0, 8), 16) % 10000;
  const selected = effectiveRate >= 100
    ? true
    : effectiveRate <= 0
      ? false
      : bucket < Math.round(effectiveRate * 100);
  return {
    selected,
    bucket,
    hash,
    selectionHash: hash,
    rate: effectiveRate,
    configuredRate,
    forceAll: Boolean(forceAll),
  };
}

function redactString(value, max = 1000) {
  if (value === null || value === undefined) return null;
  return redactText(String(value)).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max);
}

function curatedPaths(paths = []) {
  return (Array.isArray(paths) ? paths : [])
    .slice(0, 100)
    .map((path) => redactString(path, 300))
    .filter(Boolean);
}

function buildEvidencePacket({
  projectId = null,
  ticketId = null,
  decisionId = null,
  decision = {},
  risk = null,
  assessment = null,
  attestation = null,
  checks = null,
  diff = null,
  merge = null,
  verification = null,
} = {}) {
  const rawReasons = [
    ...(Array.isArray(decision.reasons) ? decision.reasons : []),
    ...(risk && Array.isArray(risk.reasons) ? risk.reasons : []),
  ];
  const seenReasons = new Set();
  const reasons = [];
  for (const reason of rawReasons) {
    const entry = {
      code: redactString(reason?.code || 'reason', 80),
      message: redactString(reason?.message || reason?.detail || '', 300),
    };
    const key = `${entry.code}|${entry.message}`;
    if (seenReasons.has(key)) continue;
    seenReasons.add(key);
    reasons.push(entry);
    if (reasons.length >= 30) break;
  }
  const files = Array.isArray(diff?.files) ? diff.files : [];
  const paths = curatedPaths(
    diff?.paths || files.map((file) => file?.filename || file?.path)
  );
  const packet = {
    projectId: projectId == null ? null : Number(projectId),
    ticketId: ticketId == null ? null : Number(ticketId),
    decisionId: decisionId == null ? null : String(decisionId),
    mode: redactString(decision.mode || null, 40),
    decision: redactString(decision.decision || null, 40),
    reviewedSha: redactString(
      decision.reviewed_sha || decision.reviewedSha || merge?.reviewedSha || null,
      128
    ),
    riskTier: risk && AutonomyRiskService.TIERS.includes(risk.tier) ? risk.tier : null,
    template: risk && risk.template ? redactString(risk.template, 40) : null,
    reasons,
    assessment: assessment ? {
      effort: Number.isFinite(Number(assessment.effort)) ? Number(assessment.effort) : null,
      risk: Number.isFinite(Number(assessment.risk)) ? Number(assessment.risk) : null,
      confidence: Number.isFinite(Number(assessment.confidence))
        ? Number(assessment.confidence)
        : null,
      band: redactString(assessment.band || null, 20),
      estimatorModel: redactString(
        assessment.estimator_model || assessment.estimatorModel || null, 120
      ),
    } : null,
    attestation: attestation ? {
      state: redactString(attestation.state || null, 40),
      approved: attestation.approved === true,
      reason: redactString(attestation.reason || null, 160),
      reviewedSha: redactString(attestation.reviewedSha || null, 128),
      attemptId: redactString(attestation.attemptId || null, 64),
    } : null,
    checks: checks ? {
      state: redactString(checks.state || checks.ciState || null, 40),
      headSha: redactString(checks.headSha || null, 128),
      requiredChecksOk: checks.requiredChecksOk !== false,
    } : null,
    diff: diff ? {
      changedFiles: Number.isFinite(Number(diff.changedFiles))
        ? Number(diff.changedFiles)
        : files.length,
      changedLines: Number.isFinite(Number(diff.changedLines))
        ? Number(diff.changedLines)
        : null,
      testsChanged: diff.testsChanged === true,
      paths,
    } : null,
    merge: merge ? {
      queueId: redactString(merge.queueId || merge.queue_id || null, 64),
      mergeCommitSha: redactString(
        merge.mergeCommitSha || merge.merge_commit_sha || null, 128
      ),
      provider: redactString(merge.provider || null, 40),
      reviewedSha: redactString(merge.reviewedSha || null, 128),
    } : null,
    verification: verification ? {
      status: redactString(verification.status || null, 40),
      errorCode: redactString(verification.errorCode || verification.error_code || null, 80),
    } : null,
  };
  // Re-scan the curated packet as a final defense-in-depth redaction pass.
  const safe = redactPayload(packet).payload;
  // The decision UUID is a non-secret correlation id required to review the
  // sample; preserve it after PII heuristics so the card pattern cannot turn
  // it into a redaction marker.
  if (decisionId != null) safe.decisionId = String(decisionId);
  return safe;
}

function buildEvidenceSnapshot(input = {}) {
  const packet = buildEvidencePacket({
    projectId: input.projectId ?? null,
    ticketId: input.ticketId ?? null,
    decisionId: input.decisionId ?? null,
    decision: input.decision || {},
    risk: input.risk || null,
    assessment: input.assessment || null,
    attestation: input.attestation || null,
    checks: input.checks || null,
    diff: input.diff || null,
    merge: input.merge || null,
    verification: input.verification || null,
  });
  return {
    riskTier: packet.riskTier,
    template: packet.template,
    reviewedSha: packet.reviewedSha,
    reasons: packet.reasons,
    assessment: packet.assessment,
    attestation: packet.attestation,
    checks: packet.checks,
    diff: packet.diff,
    merge: packet.merge,
    verification: packet.verification,
  };
}

function normalizeSample(row) {
  if (!row) return null;
  let evidence = row.evidence || {};
  if (typeof evidence === 'string') {
    try {
      evidence = JSON.parse(evidence);
    } catch {
      evidence = {};
    }
  }
  const safeEvidence = redactPayload(evidence).payload;
  if (evidence && typeof evidence === 'object' && evidence.decisionId != null) {
    safeEvidence.decisionId = String(evidence.decisionId);
  }
  return {
    id: row.id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    decisionId: row.decision_id,
    policyTemplate: row.policy_template,
    riskTier: row.risk_tier,
    sampleRateBasis: Number(row.sample_rate_basis),
    selectionHash: row.selection_hash,
    status: row.status,
    evidence: safeEvidence,
    selectedAt: row.selected_at || null,
    expiresAt: row.expires_at || null,
    reviewedBy: row.reviewed_by == null ? null : Number(row.reviewed_by),
    reviewedAt: row.reviewed_at || null,
    resolutionNote: row.resolution_note || null,
    rollbackIncidentId: row.rollback_incident_id || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function samplePolicy(policy = {}) {
  if (!policy) return { enabled: false, template: null, rate: 0 };
  const enabled = Boolean(policy.templateEnabled ?? policy.template_enabled);
  const template = AutonomyRiskService.effectiveTemplateFromPolicy(policy).template;
  return {
    enabled,
    template,
    rate: template.sampleRate,
  };
}

class AutonomySamplingService {
  async maybeCreateSampleForDecision({
    decisionId,
    projectId,
    ticketId,
    policy = {},
    decision = 'allow',
    risk = null,
    evidenceInputs = {},
    evidence = null,
    forceAll = false,
    actorType = 'system',
    actorId = null,
    now = new Date(),
  } = {}) {
    if (!AUTO_DECISIONS.has(String(decision))) {
      return { sampled: false, skipped: 'decision_not_auto' };
    }
    const resolvedPolicy = samplePolicy(policy);
    if (!resolvedPolicy.enabled) {
      return { sampled: false, skipped: 'template_not_enabled' };
    }
    const id = positiveId(projectId, 'projectId');
    const ticket = positiveId(ticketId, 'ticketId');
    if (!decisionId) throw new ValidationError('decisionId is required');
    const riskTier = risk && AutonomyRiskService.TIERS.includes(risk.tier)
      ? risk.tier
      : 'high';
    const selection = selectSample({
      decisionId,
      sampleRate: resolvedPolicy.rate,
      salt: sampleSalt(),
      policyTemplate: resolvedPolicy.template.name,
      riskTier,
      forceAll,
    });
    if (!selection.selected) {
      return {
        sampled: false,
        skipped: 'not_selected',
        selectionHash: selection.hash,
        rate: selection.rate,
        template: resolvedPolicy.template.name,
      };
    }
    const packet = evidence && typeof evidence === 'object'
      ? redactPayload(evidence).payload
      : buildEvidencePacket({
        projectId: id,
        ticketId: ticket,
        decisionId,
        decision: evidenceInputs.decision || {},
        risk: risk || evidenceInputs.risk,
        assessment: evidenceInputs.assessment,
        attestation: evidenceInputs.attestation,
        checks: evidenceInputs.checks,
        diff: evidenceInputs.diff,
        merge: evidenceInputs.merge,
        verification: evidenceInputs.verification,
      });
    const ttlDays = sampleTtlDays();
    const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
    return transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO autonomy_sample_reviews
           (project_id, ticket_id, decision_id, policy_template, risk_tier,
            sample_rate_basis, selection_hash, status, evidence, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8::jsonb, $9)
         ON CONFLICT (decision_id) DO NOTHING
         RETURNING *`,
        [
          id,
          ticket,
          decisionId,
          resolvedPolicy.template.name,
          riskTier,
          selection.rate,
          selection.hash,
          JSON.stringify(packet),
          expiresAt,
        ]
      );
      let row = inserted.rows?.[0];
      let duplicate = false;
      if (!row) {
        duplicate = true;
        const existing = await client.query(
          'SELECT * FROM autonomy_sample_reviews WHERE decision_id = $1 LIMIT 1',
          [decisionId]
        );
        row = existing.rows?.[0] || null;
      }
      if (row && !duplicate) {
        await AutonomyRolloutService.recordAudit({
          projectId: id,
          eventType: 'sample.selected',
          actorType,
          actorId,
          targetType: 'sample',
          targetId: row.id,
          metadata: {
            decision_id: decisionId,
            ticket_id: ticket,
            risk_tier: riskTier,
            policy_template: resolvedPolicy.template.name,
            sample_rate: selection.rate,
            selection_hash: selection.hash,
          },
        }, client);
      }
      return {
        sampled: true,
        duplicate,
        sample: normalizeSample(row),
        selectionHash: selection.hash,
        rate: selection.rate,
        template: resolvedPolicy.template.name,
      };
    });
  }

  async listSamples(projectId, { status = null, limit = DEFAULT_LIMIT } = {}) {
    const id = positiveId(projectId, 'projectId');
    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIMIT) {
      throw new ValidationError(`limit must be an integer between 1 and ${MAX_LIMIT}`);
    }
    if (status !== null && status !== undefined && status !== '') {
      if (!['pending', 'confirmed', 'vetoed', 'expired'].includes(status)) {
        throw new ValidationError('status must be pending, confirmed, vetoed or expired');
      }
    } else {
      status = null;
    }
    const result = await pool.query(
      `SELECT * FROM autonomy_sample_reviews
        WHERE project_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY selected_at DESC, id DESC
        LIMIT $3`,
      [id, status, parsedLimit]
    );
    return (result.rows || []).map(normalizeSample);
  }

  async getSample(projectId, sampleId) {
    const project = positiveId(projectId, 'projectId');
    if (!sampleId) throw new ValidationError('sampleId is required');
    const result = await pool.query(
      'SELECT * FROM autonomy_sample_reviews WHERE id = $1 AND project_id = $2',
      [sampleId, project]
    );
    if (!result.rows?.[0]) throw new NotFoundError('Autonomy sample review not found');
    return normalizeSample(result.rows[0]);
  }

  async respond({
    projectId,
    sampleId,
    action,
    rationale,
  } = {}, {
    userId = null,
    role = 'member',
  } = {}) {
    const project = positiveId(projectId, 'projectId');
    if (!sampleId) throw new ValidationError('sampleId is required');
    if (!['confirm', 'veto'].includes(action)) {
      throw new ValidationError("action must be 'confirm' or 'veto'");
    }
    if (typeof rationale !== 'string' || rationale.trim().length === 0) {
      throw new ValidationError('rationale is required and must not be empty');
    }
    if (rationale.trim().length > MAX_RATIONALE_CHARS) {
      throw new ValidationError(`rationale must be at most ${MAX_RATIONALE_CHARS} characters`);
    }
    const safeRationale = redactText(rationale.trim()).slice(0, MAX_RATIONALE_CHARS);
    const actorId = userId == null ? null : Number(userId);
    if (!Number.isInteger(actorId) || actorId <= 0) {
      throw new ForbiddenError('Authenticated project owner or super_admin required');
    }
    const targetStatus = action === 'confirm' ? 'confirmed' : 'vetoed';
    return transaction(async (client) => {
      const owner = await client.query(
        'SELECT owner_id FROM projects WHERE id = $1',
        [project]
      );
      const ownerRow = owner.rows?.[0];
      if (!ownerRow) throw new NotFoundError('Project not found');
      if (role !== 'super_admin' && String(ownerRow.owner_id) !== String(actorId)) {
        throw new ForbiddenError('Only the project owner or super_admin can review audit samples');
      }
      const found = await client.query(
        `SELECT * FROM autonomy_sample_reviews
          WHERE id = $1 AND project_id = $2
          FOR UPDATE`,
        [sampleId, project]
      );
      const row = found.rows?.[0];
      if (!row) throw new NotFoundError('Autonomy sample review not found');
      if (row.status !== 'pending') {
        if (row.status === targetStatus) {
          return { sample: normalizeSample(row), idempotent: true, action };
        }
        throw new ConflictError(
          `Autonomy sample review is already ${row.status}`,
          { status: row.status }
        );
      }
      if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
        const error = new ConflictError('Autonomy sample review has expired', {
          expiresAt: row.expires_at,
        });
        error.code = 'SAMPLE_EXPIRED';
        throw error;
      }
      let incidentId = null;
      if (action === 'veto') {
        const decision = await client.query(
          `SELECT ticket_id, merge_queue_id, merge_commit_sha, mode, decision
             FROM autonomy_decisions
            WHERE id = $1
            LIMIT 1`,
          [row.decision_id]
        );
        const decisionRow = decision.rows?.[0] || {};
        const incidentReason = redactText(
          `Autonomy audit sample vetoed: ${safeRationale}`
        ).slice(0, 1000);
        const incident = await client.query(
          `INSERT INTO merge_incidents
             (project_id, ticket_id, merge_queue_id, merge_commit_sha,
              status, reason, severity)
           VALUES ($1, $2, $3, $4, 'open', $5, 'high')
           RETURNING id`,
          [
            project,
            Number(decisionRow.ticket_id || row.ticket_id),
            decisionRow.merge_queue_id || null,
            decisionRow.merge_commit_sha || null,
            incidentReason,
          ]
        );
        incidentId = incident.rows?.[0]?.id || null;
      }
      const updated = await client.query(
        `UPDATE autonomy_sample_reviews
            SET status = $2,
                reviewed_by = $3,
                reviewed_at = NOW(),
                resolution_note = $4,
                rollback_incident_id = $5,
                updated_at = NOW()
          WHERE id = $1
            AND status = 'pending'
        RETURNING *`,
        [sampleId, targetStatus, actorId, safeRationale, incidentId]
      );
      const updatedRow = updated.rows?.[0];
      if (!updatedRow) {
        const latest = await client.query(
          'SELECT * FROM autonomy_sample_reviews WHERE id = $1',
          [sampleId]
        );
        const latestRow = latest.rows?.[0];
        if (latestRow && latestRow.status === targetStatus) {
          return { sample: normalizeSample(latestRow), idempotent: true, action };
        }
        throw new ConflictError('Autonomy sample review changed concurrently');
      }
      await AutonomyRolloutService.recordAudit({
        projectId: project,
        eventType: action === 'veto' ? 'sample.vetoed' : 'sample.confirmed',
        actorType: 'human',
        actorId,
        targetType: 'sample',
        targetId: sampleId,
        reason: safeRationale,
        metadata: {
          decision_id: row.decision_id,
          ticket_id: Number(row.ticket_id),
          risk_tier: row.risk_tier,
          policy_template: row.policy_template,
          action,
          rollback_incident_id: incidentId,
        },
      }, client);
      return {
        sample: normalizeSample(updatedRow),
        idempotent: false,
        action,
        rollbackIncidentId: incidentId,
      };
    });
  }

  startExpirySweep() {
    const raw = Number(process.env.AUTONOMY_SAMPLE_SWEEP_INTERVAL_SECONDS);
    const seconds = Number.isFinite(raw) && raw > 0 ? Math.max(30, Math.min(86_400, raw)) : 300;
    const interval = setInterval(() => {
      this.expirePendingSamples({ limit: 100 }).catch((error) => {
        logger.error(`Autonomy sample expiry sweep failed: ${error.message}`);
      });
    }, seconds * 1000);
    if (typeof interval.unref === 'function') interval.unref();
    return interval;
  }

  async expirePendingSamples({ limit = 100 } = {}) {
    const bounded = Math.min(
      MAX_LIMIT,
      Math.max(1, Number(limit) || 100)
    );
    const result = await pool.query(
      `WITH expired AS (
         SELECT id
           FROM autonomy_sample_reviews
          WHERE status = 'pending' AND expires_at <= NOW()
          ORDER BY expires_at ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE autonomy_sample_reviews s
          SET status = 'expired', updated_at = NOW()
         FROM expired e
        WHERE s.id = e.id
       RETURNING s.*`,
      [bounded]
    );
    const samples = (result.rows || []).map(normalizeSample);
    for (const sample of samples) {
      await AutonomyRolloutService.recordAudit({
        projectId: sample.projectId,
        eventType: 'sample.expired',
        actorType: 'system',
        targetType: 'sample',
        targetId: sample.id,
        reason: 'sample review TTL expired',
        metadata: { decision_id: sample.decisionId },
      });
    }
    return { expired: samples.length, samples };
  }
}

const instance = new AutonomySamplingService();
module.exports = instance;
module.exports.AutonomySamplingService = AutonomySamplingService;
module.exports.DEFAULT_SALT = DEFAULT_SALT;
module.exports.MAX_RATIONALE_CHARS = MAX_RATIONALE_CHARS;
module.exports.selectionHashFor = selectionHashFor;
module.exports.selectSample = selectSample;
module.exports.buildEvidencePacket = buildEvidencePacket;
module.exports.buildEvidenceSnapshot = buildEvidenceSnapshot;
module.exports.normalizeSample = normalizeSample;
module.exports.sampleSalt = sampleSalt;
module.exports.sampleTtlDays = sampleTtlDays;
module.exports.validRate = validRate;
