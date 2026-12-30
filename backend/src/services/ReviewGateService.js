const { pool } = require('../db');
const logger = require('../utils/logger');
const { ValidationError, ConflictError } = require('../errors/HttpError');

const MODES = Object.freeze(['off', 'warn', 'enforce']);
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const REASON_MESSAGES = Object.freeze({
  review_required: 'A completed reviewer approval is required for the current head SHA',
  review_not_approved: 'The reviewer did not approve the current head SHA',
  review_second_pass_blocked: 'The second review pass is blocking or was not finalized as approved',
  reviewer_identity_missing: 'An authenticated agent reviewer session identity is required',
  reviewer_not_agent: 'An agent reviewer session is required for merge attestation',
  reviewer_session_not_distinct: 'The reviewer session must differ from the writer session',
  reviewer_model_not_distinct: 'The reviewer model must differ from the writer model',
  reviewer_model_unverifiable: 'The reviewer and writer models could not be verified as distinct',
  qa_required: 'A behavioral QA pass is required for the current head SHA',
  qa_not_passed: 'Behavioral QA did not pass for the current head SHA',
});

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function normalizeSha(value) {
  if (typeof value !== 'string' || !SHA_RE.test(value.trim())) {
    throw new ValidationError('headSha must be a 40- or 64-character hexadecimal SHA');
  }
  return value.trim().toLowerCase();
}

function normalizeMode(value) {
  const mode = value == null ? 'enforce' : String(value).trim().toLowerCase();
  if (!MODES.includes(mode)) {
    throw new ValidationError(`review_gate_mode must be one of: ${MODES.join(', ')}`);
  }
  return mode;
}

function normalizeSettings(row = {}) {
  return {
    mode: normalizeMode(row.review_gate_mode ?? row.mode ?? 'enforce'),
    requireDistinctSession: (row.review_require_distinct_session
      ?? row.requireDistinctSession ?? true) !== false,
    requireDistinctModel: (row.review_require_distinct_model
      ?? row.requireDistinctModel ?? false) === true,
    requireAgentReviewer: (row.review_require_agent_reviewer
      ?? row.requireAgentReviewer ?? true) !== false,
  };
}

function lowerText(value) {
  if (value == null) return null;
  const text = String(value).trim().toLowerCase();
  return text || null;
}

class ReviewGateService {
  constructor({ db = pool, log = logger } = {}) {
    this.db = db;
    this.log = log;
  }

  async settings(projectId, db = this.db) {
    const id = positiveId(projectId, 'projectId');
    const { rows } = await db.query(
      `SELECT review_gate_mode, review_require_distinct_session,
              review_require_distinct_model, review_require_agent_reviewer
         FROM projects
        WHERE id = $1 AND deleted_at IS NULL`,
      [id]
    );
    return normalizeSettings(rows[0] || {});
  }

  async _primaryAttempt(ticketId, headSha, db) {
    const { rows } = await db.query(
      `SELECT *
         FROM ticket_review_attempts
        WHERE ticket_id = $1
          AND reviewed_sha = $2
          AND review_pass = 'primary'
          AND status = 'completed'
        ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
        LIMIT 1`,
      [ticketId, headSha]
    );
    return rows[0] || null;
  }

  async _secondPassState(ticketId, headSha, db) {
    const { rows } = await db.query(
      `SELECT reason, mode
         FROM ticket_review_pass_events
        WHERE ticket_id = $1
          AND reviewed_sha = $2
          AND event = 'finalized'
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [ticketId, headSha]
    );
    const finalized = rows[0] || null;
    const second = await db.query(
      `SELECT verdict
         FROM ticket_review_attempts
        WHERE ticket_id = $1
          AND reviewed_sha = $2
          AND review_pass = 'second'
          AND status = 'completed'
        ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
        LIMIT 1`,
      [ticketId, headSha]
    );
    const secondVerdict = second.rows[0]?.verdict || null;
    if (finalized) {
      if (finalized.reason && String(finalized.reason).toLowerCase() !== 'approve') {
        return { blocked: true, finalizedReason: finalized.reason, secondVerdict };
      }
      return { blocked: false, finalizedReason: finalized.reason || null, secondVerdict };
    }
    if (secondVerdict && String(secondVerdict).toLowerCase() !== 'approve') {
      return { blocked: true, finalizedReason: null, secondVerdict };
    }
    return { blocked: false, finalizedReason: null, secondVerdict };
  }

  async _writerRuns(ticketId, headSha, db) {
    const { rows } = await db.query(
      `SELECT runtime_id, session_id, provider, model
         FROM harness_runs
        WHERE ticket_id = $1
          AND lower(head_sha) = $2
        ORDER BY started_at DESC
        LIMIT 50`,
      [ticketId, headSha]
    );
    return rows || [];
  }

  /**
   * Evaluate the exact-SHA review attestation for a ticket head. Never mutates
   * state and never trusts provider/model from request prose: reviewer identity
   * and writer identity come from server-stored rows.
   */
  async evaluate(projectId, ticketId, headSha, { settings = null, db = this.db } = {}) {
    const project = positiveId(projectId, 'projectId');
    const ticket = positiveId(ticketId, 'ticketId');
    const sha = normalizeSha(headSha);
    const policy = settings ? normalizeSettings(settings) : await this.settings(project, db);
    const QaVerificationService = require('./QaVerificationService');
    let qaGate;
    try {
      qaGate = await QaVerificationService.evaluateGate(ticket, sha, { db });
    } catch (error) {
      this.log.warn(`Required QA gate check failed for ticket ${ticket}: ${error.message}`);
      qaGate = {
        required: true,
        passed: false,
        reason: 'qa_required',
        verdict: null,
        qaId: null,
        headSha: sha,
      };
    }
    const qaBlocked = qaGate.required === true && qaGate.passed !== true;
    if (policy.mode === 'off') {
      return {
        mode: 'off',
        state: qaBlocked ? 'blocked' : 'disabled',
        required: qaBlocked,
        approved: false,
        reason: qaBlocked ? qaGate.reason : null,
        reviewedSha: sha,
        checkedAt: new Date().toISOString(),
        qa: qaGate,
      };
    }

    const attempt = await this._primaryAttempt(ticket, sha, db);
    const base = {
      mode: policy.mode,
      required: true,
      reviewedSha: sha,
      attemptId: attempt ? attempt.id : null,
      checkedAt: new Date().toISOString(),
      reviewer: attempt ? {
        kind: attempt.reviewer_kind || null,
        runtimeId: attempt.reviewer_runtime_id == null ? null : Number(attempt.reviewer_runtime_id),
        sessionId: attempt.reviewer_session_id || null,
        provider: lowerText(attempt.provider),
        model: lowerText(attempt.model),
      } : null,
      writer: {
        runtimeIds: [],
        sessionIds: [],
        models: [],
      },
      secondPass: { blocked: false, finalizedReason: null, secondVerdict: null },
      qa: qaGate,
    };

    const blocked = (reason, extra = {}) => ({
      ...base,
      ...extra,
      state: 'blocked',
      approved: false,
      reason,
    });

    if (!attempt) return blocked('review_required');
    if (String(attempt.verdict || '').toLowerCase() !== 'approve') {
      return blocked('review_not_approved');
    }

    const secondPass = await this._secondPassState(ticket, sha, db);
    base.secondPass = {
      blocked: secondPass.blocked === true,
      finalizedReason: secondPass.finalizedReason,
      secondVerdict: secondPass.secondVerdict,
    };
    if (secondPass.blocked) return blocked('review_second_pass_blocked');

    if (policy.requireAgentReviewer) {
      if (!attempt.reviewer_kind) return blocked('reviewer_identity_missing');
      if (attempt.reviewer_kind !== 'agent') return blocked('reviewer_not_agent');
      if (attempt.reviewer_runtime_id == null) return blocked('reviewer_identity_missing');
    }

    const writerRows = await this._writerRuns(ticket, sha, db);
    const writerRuntimeIds = [...new Set(writerRows
      .map(row => row.runtime_id == null ? null : String(row.runtime_id))
      .filter(Boolean))];
    const writerSessionIds = [...new Set(writerRows
      .map(row => row.session_id ? String(row.session_id) : null)
      .filter(Boolean))];
    const writerModels = [...new Set(writerRows
      .map(row => lowerText(row.model))
      .filter(Boolean))];
    base.writer = { runtimeIds: writerRuntimeIds, sessionIds: writerSessionIds, models: writerModels };

    if (policy.requireDistinctSession) {
      if (writerRuntimeIds.length > 0 && attempt.reviewer_runtime_id == null) {
        return blocked('reviewer_identity_missing');
      }
      if (attempt.reviewer_runtime_id != null
          && writerRuntimeIds.includes(String(attempt.reviewer_runtime_id))) {
        return blocked('reviewer_session_not_distinct');
      }
      if (attempt.reviewer_session_id
          && writerSessionIds.includes(String(attempt.reviewer_session_id))) {
        return blocked('reviewer_session_not_distinct');
      }
    }

    if (policy.requireDistinctModel && writerRows.length > 0) {
      const reviewerModel = lowerText(attempt.model);
      if (!reviewerModel) return blocked('reviewer_model_unverifiable');
      if (writerModels.length === 0) return blocked('reviewer_model_unverifiable');
      if (writerModels.includes(reviewerModel)) {
        return blocked('reviewer_model_not_distinct');
      }
    }

    if (qaBlocked) {
      return blocked(qaGate.reason || 'qa_required', { qa: qaGate });
    }

    return {
      ...base,
      state: 'approved',
      approved: true,
      reason: null,
      attemptId: attempt.id,
    };
  }

  /**
   * Gate helper for merge callers: enforce throws 409; warn/off return the
   * evaluated status so callers can audit/log it without blocking.
   */
  async assertMergeable(projectId, ticketId, headSha, options = {}) {
    const result = await this.evaluate(projectId, ticketId, headSha, options);
    if (result.state === 'blocked' && result.mode === 'enforce') {
      const error = new ConflictError(
        REASON_MESSAGES[result.reason] || 'The review attestation gate blocked the merge'
      );
      error.details = { reason: result.reason, reviewGate: result };
      throw error;
    }
    if (result.state === 'blocked' && result.mode === 'warn') {
      this.log.warn(
        `Review attestation warning for ticket ${ticketId} at ${result.reviewedSha}: ${result.reason}`
      );
    }
    return result;
  }
}

const service = new ReviewGateService();
module.exports = service;
module.exports.ReviewGateService = ReviewGateService;
module.exports.normalizeSettings = normalizeSettings;
module.exports.REASON_MESSAGES = REASON_MESSAGES;
