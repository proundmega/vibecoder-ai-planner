const { pool } = require('../db');
const { NotFoundError, ValidationError, ConflictError, ForbiddenError } = require('../errors/HttpError');
const ReviewAttemptStore = require('./ReviewAttemptStore');
const ReviewFindingStore = require('./ReviewFindingStore');
const ReviewAggregator = require('./ReviewAggregator');
const SecondReviewPolicy = require('./SecondReviewPolicy');
const SecondReviewProviderService = require('./SecondReviewProviderService');

/**
 * fg-47 slice 2: second-review decisions, aggregation and pass events.
 *
 * The service is the single owner of the trigger decision and the aggregate
 * policy. The agent supplies the changed-file list and runs the model; it never
 * re-implements `SecondReviewPolicy` or `ReviewAggregator` in Java.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const EVENT_TYPES = Object.freeze([
  'selected', 'skipped', 'started', 'completed', 'failed', 'aggregated', 'escalated',
  'finalized',
]);
const MAX_FILES = 500;
const MAX_FILE_CHARS = 1024;

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function uuid(value, field) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ValidationError(`${field} must be a UUID`);
  }
  return value;
}

function reviewedSha(value, field = 'reviewedSha') {
  if (typeof value !== 'string' || !SHA_RE.test(value.trim())) {
    throw new ValidationError(`${field} must be a 40- or 64-character hexadecimal SHA`);
  }
  return value.trim().toLowerCase();
}

function fileList(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new ValidationError('files must be an array of paths');
  }
  if (value.length > MAX_FILES) {
    throw new ValidationError(`files exceeds ${MAX_FILES} entries`);
  }
  return value.map((file, index) => {
    if (typeof file !== 'string' || file.trim() === '') {
      throw new ValidationError(`files[${index}] must be a non-empty path`);
    }
    const path = file.trim();
    if (path.length > MAX_FILE_CHARS) {
      throw new ValidationError(`files[${index}] exceeds ${MAX_FILE_CHARS} characters`);
    }
    return path;
  });
}

function optionalText(value, field, max = 255) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) {
    throw new ValidationError(`${field} exceeds ${max} characters`);
  }
  return text;
}

function eventType(value) {
  const event = String(value || '').trim().toLowerCase();
  if (!EVENT_TYPES.includes(event)) {
    throw new ValidationError(`event must be one of: ${EVENT_TYPES.join(', ')}`);
  }
  return event;
}

function reviewPass(value) {
  const pass = value == null ? 'second' : String(value).trim().toLowerCase();
  if (!ReviewAttemptStore.REVIEW_PASSES.includes(pass)) {
    throw new ValidationError(
      `reviewPass must be one of: ${ReviewAttemptStore.REVIEW_PASSES.join(', ')}`);
  }
  return pass;
}

function attemptForTicket(attempt, ticketId, field) {
  if (!attempt || Number(attempt.ticket_id) !== Number(ticketId)) {
    throw new NotFoundError(`${field} not found for this ticket`);
  }
  return attempt;
}

async function insertEvent({
  ticketId,
  attemptId = null,
  parentAttemptId = null,
  reviewedSha: sha,
  reviewPass: pass = 'second',
  event,
  reason = null,
  mode = null,
  trigger = null,
  provider = null,
  model = null,
  independent = null,
  promptVersion = null,
  detail = null,
}) {
  const { rows } = await pool.query(
    `INSERT INTO ticket_review_pass_events
       (ticket_id, attempt_id, parent_attempt_id, reviewed_sha, review_pass,
        event, reason, mode, trigger, provider, model, independent,
        prompt_version, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)
     RETURNING *`,
    [
      ticketId,
      attemptId,
      parentAttemptId,
      reviewedSha(sha),
      reviewPass(pass),
      eventType(event),
      optionalText(reason, 'reason'),
      mode == null ? null : String(mode).toLowerCase(),
      trigger == null ? null : String(trigger).toLowerCase(),
      optionalText(provider, 'provider'),
      optionalText(model, 'model'),
      independent == null ? null : Boolean(independent),
      optionalText(promptVersion, 'promptVersion', 64),
      detail == null ? null : JSON.stringify(detail),
    ]
  );
  return rows[0];
}

/**
 * fg-47 D8: the last completed second-pass findings for this ticket on an
 * earlier SHA, so a re-review can carry prior context. Bounded to 20 rows;
 * the primary's review of the same SHA is not "previous".
 */
async function previousSecondFindings(ticketId, currentSha, primaryCompletedAt) {
  const previous = await pool.query(
    `SELECT id
       FROM ticket_review_attempts
      WHERE ticket_id = $1
        AND review_pass = 'second'
        AND status = 'completed'
        AND reviewed_sha <> $2
        AND completed_at < $3
      ORDER BY completed_at DESC NULLS LAST, created_at DESC
      LIMIT 1`,
    [ticketId, currentSha, primaryCompletedAt]
  );
  if (!previous.rows[0]) return [];
  const findings = await ReviewFindingStore.listForAttempt(previous.rows[0].id);
  return findings.slice(0, 20).map((finding) => ({
    severity: finding.severity,
    file: finding.file,
    line: finding.line,
    message: finding.message,
  }));
}

/**
 * Decide whether a second pass may run for a completed primary attempt.
 * Records the decision (selected/skipped) plus the configured pass identity.
 */
async function decide(ticketId, primaryAttemptId, options = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const attemptId = uuid(primaryAttemptId, 'primaryAttemptId');
  const files = fileList(options.files);
  const disagreement = options.disagreement === true;

  const primary = attemptForTicket(
    await ReviewAttemptStore.findById(attemptId), id, 'review attempt');
  if (primary.review_pass !== 'primary') {
    throw new ConflictError('SecondReview decisions require a primary attempt');
  }
  if (primary.status !== 'completed') {
    throw new ConflictError('SecondReview decisions require a completed primary attempt');
  }

  const primaryFindings = await ReviewFindingStore.listForAttempt(attemptId);
  const previousFindings = await previousSecondFindings(
    id, primary.reviewed_sha, primary.completed_at);
  const pass = SecondReviewPolicy.resolvePass({
    primaryProvider: primary.provider,
    primaryModel: primary.model,
  });
  const cfg = SecondReviewPolicy.config();

  // A SHA that already applied its terminal side effect must not be
  // re-decided or re-aggregated on every poll.
  const finalized = await pool.query(
    `SELECT id
       FROM ticket_review_pass_events
      WHERE ticket_id = $1 AND reviewed_sha = $2 AND event = 'finalized'
      ORDER BY created_at DESC
      LIMIT 1`,
    [id, primary.reviewed_sha]
  );
  if (finalized.rows[0]) {
    return {
      run: false,
      finalized: true,
      reason: 'already_finalized',
      mode: cfg.mode,
      trigger: cfg.trigger,
      highRisk: false,
      primaryBlocking: false,
      costCapped: false,
      capReason: null,
      // fg-175 D11: a skipped decision never resolves a pass identity or
      // verdict; callers must gate on `run`.
      independent: false,
      fallback: null,
      provider: null,
      model: null,
      promptVersion: null,
      maxTokens: cfg.maxTokens,
      maxDurationMinutes: cfg.maxDurationMinutes,
      previousFindings: [],
      primary: {
        attemptId,
        verdict: primary.verdict,
        provider: primary.provider,
        model: primary.model,
        round: primary.round,
      },
      second: null,
      eventId: null,
    };
  }

  const decision = SecondReviewPolicy.decide({
    files,
    primaryFindings,
    disagreement,
  });

  const existing = await pool.query(
    `SELECT id, status, verdict, failure_reason
       FROM ticket_review_attempts
      WHERE ticket_id = $1 AND reviewed_sha = $2 AND review_pass = 'second'
      ORDER BY created_at DESC
      LIMIT 1`,
    [id, primary.reviewed_sha]
  );
  const second = existing.rows[0] || null;

  // fg-162 D7/D9: a pass that already exhausted its token/time cap must not
  // start another provider call. The failed attempt keeps the cap reason; the
  // decision records `cost_capped` and the runner escalates instead of
  // falling through to the primary verdict. A disabled feature (mode or
  // trigger off) keeps its normal mode_off/trigger_off behavior even when an
  // earlier capped attempt exists.
  const priorCap = decision.mode !== 'off'
    && decision.trigger !== 'off'
    && second
    && second.status === 'failed'
    && String(second.failure_reason || '').startsWith('cost_capped');
  const priorCapReason = priorCap
    ? (String(second.failure_reason || '').slice('cost_capped:'.length).trim()
        .split(/\s+/)[0] || 'cap_exhausted')
    : null;
  const effectiveDecision = priorCap
    ? {
      ...decision,
      run: false,
      reason: 'cost_capped',
      costCapped: true,
      capReason: priorCapReason,
    }
    : decision;

  const selected = effectiveDecision.run === true;
  // fg-175 D11: a skipped decision records no resolved pass identity/fallback.
  const event = await insertEvent({
    ticketId: id,
    attemptId,
    reviewedSha: primary.reviewed_sha,
    reviewPass: 'second',
    event: selected ? 'selected' : 'skipped',
    reason: effectiveDecision.reason,
    mode: effectiveDecision.mode,
    trigger: effectiveDecision.trigger,
    provider: selected ? pass.provider : null,
    model: selected ? pass.model : null,
    independent: selected ? pass.independent : false,
    promptVersion: selected ? pass.promptVersion : null,
    detail: {
      highRisk: effectiveDecision.highRisk,
      primaryBlocking: effectiveDecision.primaryBlocking,
      fallback: selected ? pass.fallback : null,
      secondAttemptId: second ? second.id : null,
      secondStatus: second ? second.status : null,
      ...(priorCap ? {
        costCapped: true,
        capReason: effectiveDecision.capReason,
      } : {}),
    },
  });
  // fg-175 D11: when the decision is not to run, do not resolve a pass identity
  // or return an existing second-pass verdict as if the pass executed. The
  // primary metadata stays for the caller's finalize path.
  return {
    run: selected,
    reason: effectiveDecision.reason,
    mode: effectiveDecision.mode,
    trigger: effectiveDecision.trigger,
    highRisk: effectiveDecision.highRisk,
    primaryBlocking: effectiveDecision.primaryBlocking,
    costCapped: effectiveDecision.costCapped === true,
    capReason: effectiveDecision.capReason || null,
    independent: selected ? pass.independent : false,
    fallback: selected ? pass.fallback : null,
    provider: selected ? pass.provider : null,
    model: selected ? pass.model : null,
    promptVersion: selected ? pass.promptVersion : null,
    maxTokens: cfg.maxTokens,
    maxDurationMinutes: cfg.maxDurationMinutes,
    previousFindings: selected ? previousFindings : [],
    primary: {
      attemptId,
      verdict: primary.verdict,
      provider: primary.provider,
      model: primary.model,
      round: primary.round,
    },
    second: selected && second ? {
      attemptId: second.id,
      status: second.status,
      verdict: second.verdict,
    } : null,
    eventId: event.id,
  };
}

/**
 * Aggregate a completed primary and second attempt. The per-pass findings stay
 * authoritative; the aggregate is a derived decision and is not persisted as
 * findings.
 */
async function aggregate(ticketId, options = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const primaryAttemptId = uuid(options.primaryAttemptId, 'primaryAttemptId');
  const secondAttemptId = uuid(options.secondAttemptId, 'secondAttemptId');

  const primary = attemptForTicket(
    await ReviewAttemptStore.findById(primaryAttemptId), id, 'primary review attempt');
  const second = attemptForTicket(
    await ReviewAttemptStore.findById(secondAttemptId), id, 'second review attempt');

  if (primary.review_pass !== 'primary' || second.review_pass !== 'second') {
    throw new ConflictError('aggregate requires one primary and one second attempt');
  }
  if (primary.status !== 'completed' || second.status !== 'completed') {
    throw new ConflictError('aggregate requires completed review attempts');
  }
  if (String(primary.reviewed_sha).toLowerCase()
      !== String(second.reviewed_sha).toLowerCase()) {
    throw new ConflictError('review passes must target the same SHA');
  }
  if (second.parent_attempt_id == null
      || String(second.parent_attempt_id) !== String(primary.id)) {
    throw new ConflictError('the second attempt must link the primary attempt');
  }

  const primaryFindings = await ReviewFindingStore.listForAttempt(primaryAttemptId);
  const secondFindings = await ReviewFindingStore.listForAttempt(secondAttemptId);
  const cfg = SecondReviewPolicy.config();
  const mode = options.mode == null
    ? cfg.mode
    : String(options.mode).toLowerCase();
  // fg-162 D7/D9: enforce the per-pass caps against the stored attempt usage
  // (tokens_in + tokens_out, duration_ms). A capped second pass escalates with
  // both evidence sets instead of silently gating or approving.
  const hasTokenUsage = second.tokens_in != null || second.tokens_out != null;
  const tokens = hasTokenUsage
    ? Number(second.tokens_in || 0) + Number(second.tokens_out || 0)
    : null;
  const durationMs = second.duration_ms == null ? null : Number(second.duration_ms);
  const capReason = SecondReviewPolicy.capExceeded({ tokens, durationMs }, process.env);
  const result = ReviewAggregator.aggregate(primaryFindings, secondFindings, {
    primaryAttemptId,
    secondAttemptId,
    mode,
    capReason,
  });

  const escalationReasons = result.decision.escalationReasons || [];
  const reason = escalationReasons.length > 0
    ? escalationReasons.join(',').slice(0, 255)
    : result.decision.block ? 'blocking' : 'advisory';
  await insertEvent({
    ticketId: id,
    attemptId: secondAttemptId,
    parentAttemptId: primaryAttemptId,
    reviewedSha: primary.reviewed_sha,
    reviewPass: 'second',
    event: 'aggregated',
    reason,
    mode: result.decision.mode,
    provider: second.provider,
    model: second.model,
    independent: true,
    promptVersion: second.prompt_version,
    detail: {
      counts: result.counts,
      block: result.decision.block,
      escalate: result.decision.escalate,
      primaryBlocking: result.decision.primaryBlocking,
      secondBlocking: result.decision.secondBlocking,
      escalationReasons,
      capReason,
      tokens: hasTokenUsage ? tokens : null,
      durationMs,
    },
  });

  return result;
}

/**
 * fg-162 D6: resolve the configured cross-provider second-pass credential.
 * The primary attempt proves the ticket/SHA pair; only the configured
 * provider/model from SECOND_REVIEW_* is eligible, scoped to the ticket's
 * project and the reviewer role. The key is returned only to the authenticated
 * reviewer runtime (no-store) and is never written to events or decisions.
 */
async function providerConfig(ticketId, primaryAttemptId, options = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const attemptId = uuid(primaryAttemptId, 'primaryAttemptId');
  const primary = attemptForTicket(
    await ReviewAttemptStore.findById(attemptId), id, 'review attempt');
  if (primary.review_pass !== 'primary') {
    throw new ConflictError('SecondReview provider config requires a primary attempt');
  }
  if (primary.status !== 'completed') {
    throw new ConflictError('SecondReview provider config requires a completed primary attempt');
  }
  const pass = SecondReviewPolicy.resolvePass({
    primaryProvider: primary.provider,
    primaryModel: primary.model,
  });
  if (!pass.enabled) {
    const error = new ConflictError('SecondReview is disabled');
    error.code = 'SECOND_REVIEW_DISABLED';
    throw error;
  }
  if (!pass.independent) {
    throw new ConflictError('SecondReview provider is not configured as an independent pass');
  }
  // The credential is only handed out for a pass the backend already selected
  // for this primary attempt and that has not been finalized. This keeps the
  // default-off feature from exposing another provider's key on demand.
  const selection = await pool.query(
    `SELECT
       EXISTS (
         SELECT 1 FROM ticket_review_pass_events
          WHERE ticket_id = $1 AND reviewed_sha = $2 AND review_pass = 'second'
            AND event = 'selected' AND attempt_id = $3
       ) AS selected,
       EXISTS (
         SELECT 1 FROM ticket_review_pass_events
          WHERE ticket_id = $1 AND reviewed_sha = $2 AND review_pass = 'second'
            AND event = 'finalized'
       ) AS finalized`,
    [id, primary.reviewed_sha, primary.id]
  );
  const state = selection.rows?.[0] || {};
  if (state.selected !== true || state.finalized === true) {
    const error = new ConflictError(
      'SecondReview pass is not selected for this primary attempt');
    error.code = 'SECOND_REVIEW_NOT_SELECTED';
    throw error;
  }
  const config = await SecondReviewProviderService.decryptConfig(id, {
    provider: pass.provider,
    model: pass.model,
  });
  if (!config) {
    const error = new NotFoundError(
      'No active verified reviewer provider model matches the configured second pass');
    error.code = 'SECOND_PROVIDER_UNAVAILABLE';
    error.details = {
      provider: pass.provider,
      model: pass.model,
      fallback: pass.fallback,
    };
    throw error;
  }
  await SecondReviewProviderService.auditRead({
    ticketId: id,
    attemptId,
    runtimeId: options.runtimeId == null ? null : options.runtimeId,
    config,
  });
  return {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    maxTokens: config.maxTokens,
    effort: config.effort,
    apiKey: config.apiKey,
  };
}

/**
 * Persist an agent lifecycle event (started/completed/failed/skipped/escalated).
 * Attempt ownership is re-checked here; the route already scopes the runtime.
 */
async function recordEvent(ticketId, body = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const event = eventType(body.event);
  if (event === 'selected') {
    // Selection is the backend decision path's authority (decide()); an
    // agent-reported selected event could otherwise forge the provider-config
    // gate and expose the second-provider credential.
    const error = new ForbiddenError(
      'selected pass events are recorded only by the backend decision path');
    error.code = 'PASS_EVENT_FORBIDDEN';
    throw error;
  }
  const attemptId = body.attemptId == null
    ? null
    : uuid(body.attemptId, 'attemptId');
  const sha = reviewedSha(body.reviewedSha);
  if (attemptId != null) {
    const attempt = attemptForTicket(
      await ReviewAttemptStore.findById(attemptId), id, 'review attempt');
    if (String(attempt.reviewed_sha).toLowerCase() !== sha) {
      throw new ConflictError('review attempt does not target the supplied SHA');
    }
  }
  return insertEvent({
    ticketId: id,
    attemptId,
    parentAttemptId: body.parentAttemptId == null
      ? null
      : uuid(body.parentAttemptId, 'parentAttemptId'),
    reviewedSha: sha,
    reviewPass: body.reviewPass,
    event: body.event,
    reason: body.reason,
    mode: body.mode,
    trigger: body.trigger,
    provider: body.provider,
    model: body.model,
    independent: body.independent,
    promptVersion: body.promptVersion,
    detail: body.detail,
  });
}

async function listEvents(ticketId, options = {}) {
  const id = positiveId(ticketId, 'ticketId');
  const sha = options.sha == null ? null : reviewedSha(options.sha, 'sha');
  const limit = options.limit == null ? 50 : Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new ValidationError('limit must be an integer between 1 and 200');
  }
  const { rows } = await pool.query(
    `SELECT * FROM ticket_review_pass_events
      WHERE ticket_id = $1
        AND ($2::text IS NULL OR reviewed_sha = $2)
      ORDER BY created_at DESC
      LIMIT $3`,
    [id, sha, limit]
  );
  return rows;
}

module.exports = {
  EVENT_TYPES,
  decide,
  aggregate,
  providerConfig,
  recordEvent,
  listEvents,
};
