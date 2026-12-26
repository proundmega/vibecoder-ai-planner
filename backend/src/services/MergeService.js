const { pool } = require('../db');
const GitProjectService = require('./GitProjectService');
const HarnessAuditService = require('./HarnessAuditService');
const HarnessMetrics = require('./HarnessMetrics');
const PhaseService = require('./PhaseService');
const RequirementTraceService = require('./RequirementTraceService');
const CiIntegrationService = require('./CiIntegrationService');
const DefaultReviewGateService = require('./ReviewGateService');
const { getCapabilities } = require('../providers/git/GitProvider');
const logger = require('../utils/logger');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
} = require('../errors/HttpError');

/**
 * fg-36c1 (FR5/FR6/FR7/FR10): merge a review after human approval.
 *
 * The gate requires:
 * - the ticket is in `human_approval`;
 * - the review URL/provider/repo/number match the ticket's linked PR;
 * - the review head is the approved `reviewed_sha` (also for a review that
 *   was merged elsewhere);
 * - the configured checks are green (fail closed when the provider cannot
 *   report checks);
 * - the caller pins the same head (a moved head is a 409).
 *
 * Merges are serialized per project with a transaction-scoped advisory lock,
 * and the head is re-read under that lock. `MERGE_METHOD` selects
 * squash/merge/rebase (a request may override it). The audit event records the
 * base/head SHA, checks, approval evidence and merge commit before the ticket
 * moves to `done`.
 *
 * The priority merge queue and post-merge verification/rollback are later
 * slices; this one keeps the synchronous human merge safe and auditable.
 */

const MERGE_METHODS = Object.freeze(['squash', 'merge', 'rebase']);
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const NOT_MERGEABLE_STATES = new Set(['dirty', 'blocked', 'draft']);

function short(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function sameSha(left, right) {
  return short(left) !== null
    && short(right) !== null
    && short(left).toLowerCase() === short(right).toLowerCase();
}

/**
 * The review must be the ticket's own PR, not merely the same number on
 * another connected host. Compare host and path; scheme/trailing slash are
 * provider presentation details and are ignored.
 */
function sameReviewUrl(left, right) {
  const parse = (value) => {
    try {
      return new URL(String(value));
    } catch {
      return null;
    }
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return false;
  const path = value => value.replace(/\/+$/, '');
  return a.host.toLowerCase() === b.host.toLowerCase()
    && path(a.pathname) === path(b.pathname);
}

function normalizeSha(value, field = 'head SHA') {
  const sha = short(value);
  if (!sha || !SHA_RE.test(sha)) {
    throw new ValidationError(`A full ${field} is required`);
  }
  return sha.toLowerCase();
}

function truthyEnv(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return !/^(false|0|no|off)$/i.test(String(value).trim());
}

class MergeService {
  constructor({
    pool: db = pool,
    git = GitProjectService,
    events = HarnessAuditService,
    phase = PhaseService,
    metrics = HarnessMetrics,
    config = process.env,
    log = logger,
    ci = CiIntegrationService,
    reviewGate = DefaultReviewGateService,
  } = {}) {
    this.pool = db;
    this.git = git;
    this.events = events;
    this.phase = phase;
    this.metrics = metrics;
    this.config = config;
    this.log = log;
    this.ci = ci;
    this.reviewGate = reviewGate;
  }

  async _isExternalMerge(client, projectId, ticketId, review, { internalReconcile = false } = {}) {
    if (internalReconcile) return false;
    if (!review || review.number == null) return true;
    const result = await client.query(
      `SELECT id
         FROM merge_queue
        WHERE project_id = $1
          AND ticket_id = $2
          AND pr_number = $3
          AND status = 'merged'
          AND head_sha = $4
        LIMIT 1`,
      [projectId, ticketId, review.number, review.headSha || null]
    );
    return !result.rows?.[0];
  }

  requireChecks(override = null) {
    if (override !== null && override !== undefined) {
      return override === true;
    }
    return truthyEnv(this.config.MERGE_REQUIRE_CHECKS, true);
  }

  /**
   * The project policy wins when supplied by the queue or the checks route;
   * the env lists remain the fallback for a project that has not configured
   * the new columns (or for a direct service caller).
   */
  requiredChecks(override = null) {
    if (override !== null && override !== undefined) {
      return Array.isArray(override)
        ? override.map(name => String(name).trim()).filter(Boolean)
        : [];
    }
    return String(this.config.MERGE_REQUIRED_CHECKS || '')
      .split(',')
      .map(name => name.trim())
      .filter(Boolean);
  }

  resolveMethod(method) {
    const value = String(method || this.config.MERGE_METHOD || 'squash')
      .trim()
      .toLowerCase();
    if (!MERGE_METHODS.includes(value)) {
      throw new ValidationError(
        `merge method must be one of: ${MERGE_METHODS.join(', ')}`);
    }
    return value;
  }

  capabilities(providerId) {
    if (!providerId) return null;
    try {
      return getCapabilities(providerId);
    } catch {
      return null;
    }
  }

  async ticketPrUrl(ticketId) {
    const result = await this.pool.query(
      'SELECT pr_url FROM tickets WHERE id = $1 AND deleted_at IS NULL',
      [ticketId]
    );
    if (result.rows.length === 0) throw new NotFoundError('Ticket not found');
    return result.rows[0].pr_url || null;
  }

  async _combineCiChecks(projectId, ticketId, result, {
    headSha,
    requiredList,
  } = {}) {
    if (!this.ci || typeof this.ci.getCheckEvidence !== 'function') return {
      result,
      requiredList,
    };
    const evidence = await this.ci.getCheckEvidence(projectId, ticketId, {
      headSha,
      requiredChecks: requiredList,
    });
    if (!evidence || !evidence.required) return { result, requiredList };
    let effectiveRequired = Array.isArray(requiredList) ? [...requiredList] : [];
    if (evidence.requiredCheck && effectiveRequired.length > 0
        && !effectiveRequired.includes(evidence.checkName)) {
      effectiveRequired = [...effectiveRequired, evidence.checkName];
    }
    return {
      result: {
        ...result,
        checks: [...(Array.isArray(result && result.checks) ? result.checks : []), evidence.check],
      },
      requiredList: effectiveRequired,
    };
  }

  /**
   * Read-only check view. A provider without a checks API is `unsupported`
   * instead of an error so the caller can show why a merge is blocked.
   */
  async checks(projectId, ticketId, {
    provider = null,
    requireChecks = null,
    requiredChecks = null,
    includeReviewGate = true,
  } = {}) {
    const prUrl = await this.ticketPrUrl(ticketId);
    if (!prUrl) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    const review = await this.git.getReviewRequest(projectId, ticketId, { provider });
    if (!review) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    // The same binding as the merge path: a provider override must not show
    // another repository's same-numbered PR.
    if (!sameReviewUrl(review.url, prUrl)) {
      const error = new ConflictError(
        'The selected provider review does not match the ticket PR');
      error.details = {
        reason: 'review_pr_mismatch',
        expectedPrUrl: prUrl,
        reviewUrl: review.url || null,
        provider: review.provider || provider || null,
      };
      throw error;
    }
    let reviewGate = null;
    if (includeReviewGate && review.headSha
        && this.reviewGate && typeof this.reviewGate.evaluate === 'function') {
      try {
        reviewGate = await this.reviewGate.evaluate(projectId, ticketId, review.headSha);
      } catch (error) {
        this.log.warn(`Review gate evaluation failed for checks view: ${error.message}`);
        reviewGate = {
          mode: 'enforce',
          state: 'blocked',
          required: true,
          approved: false,
          reason: 'review_gate_unavailable',
          reviewedSha: review.headSha,
        };
      }
    }
    const caps = this.capabilities(review.provider || provider);
    const supportsChecks = Boolean(caps && caps.supportsChecks);
    const required = this.requireChecks(requireChecks);
    const baseRequired = this.requiredChecks(requiredChecks);
    const result = supportsChecks
      ? await this.git.getReviewChecks(projectId, ticketId, { provider })
      : {
        ticketId,
        reviewNumber: review.number,
        provider: review.provider || provider || null,
        state: 'unsupported',
        checks: [],
        headSha: review.headSha || null,
      };
    const combined = required
      ? await this._combineCiChecks(projectId, ticketId, result, {
        headSha: review.headSha || null,
        requiredList: baseRequired,
      })
      : { result, requiredList: baseRequired };
    const combinedChecks = Array.isArray(combined.result.checks)
      ? combined.result.checks
      : [];
    if (!supportsChecks && (!required || combinedChecks.length === 0)) {
      return {
        ...result,
        required,
        requiredChecks: combined.requiredList,
        ...(reviewGate ? { reviewGate } : {}),
        gate: required
          ? { state: 'unsupported', reason: 'checks_unsupported', missing: [] }
          : { state: 'skipped', reason: null, missing: [] },
      };
    }
    const gate = required
      ? this.evaluateChecks(combined.result, {
        requireChecks,
        requiredChecks: combined.requiredList,
      })
      : { required: false, state: 'skipped', checks: combined.result.checks };
    return {
      ...combined.result,
      ticketId,
      reviewNumber: review.number,
      provider: review.provider || provider || null,
      required,
      requiredChecks: combined.requiredList,
      ...(reviewGate ? { reviewGate } : {}),
      gate: {
        state: gate.state,
        reason: gate.reason || null,
        missing: gate.missing || [],
      },
    };
  }

  /**
   * Evaluate the provider checks against `MERGE_REQUIRED_CHECKS`.
   *
   * With an explicit list every named check must be present and `success`.
   * Without a list every reported check must be `success` and at least one
   * must exist; an empty result fails closed. That is deliberate: a project
   * without CI must set `MERGE_REQUIRE_CHECKS=false` explicitly.
   *
   * GitHub treats `neutral` and `skipped` as passing for required checks, so
   * the provider normalizer maps them to `success`; only a real failure or a
   * pending run blocks.
   */
  evaluateChecks(result, { requiredChecks = null } = {}) {
    const checks = Array.isArray(result && result.checks) ? result.checks : [];
    const required = this.requiredChecks(requiredChecks);
    const failure = (reason, names = []) => ({
      required: true,
      state: 'failure',
      reason,
      missing: names,
      checks,
    });

    if (required.length > 0) {
      const missing = required.filter(name => (
        !checks.some(check => check.name === name)
      ));
      const failing = required.filter(name => (
        checks
          .filter(check => check.name === name)
          .some(check => check.state !== 'success')
      ));
      if (missing.length > 0 || failing.length > 0) {
        const reason = missing.length > 0 ? 'required_check_missing' : 'required_check_failed';
        return failure(reason, [...new Set([...missing, ...failing])]);
      }
      return { required: true, state: 'success', checks };
    }

    if (checks.length === 0) return failure('no_checks_reported');
    if (checks.some(check => check.state === 'failure')) {
      return failure('check_failed');
    }
    if (checks.some(check => check.state === 'pending')) {
      return { required: true, state: 'pending', reason: 'check_pending', checks };
    }
    // Only `success` is green. A provider that reports an unexpected state
    // must not slip through the "no failure, no pending" path.
    if (checks.some(check => check.state !== 'success')) {
      return failure('check_unknown');
    }
    return { required: true, state: 'success', checks };
  }

  async gateChecks(projectId, ticketId, {
    provider,
    review,
    requireChecks = null,
    requiredChecks = null,
  }) {
    if (!this.requireChecks(requireChecks)) {
      return { required: false, state: 'skipped', checks: [] };
    }
    const caps = this.capabilities(review.provider || provider);
    const supportsChecks = Boolean(caps && caps.supportsChecks);
    const result = supportsChecks
      ? await this.git.getReviewChecks(projectId, ticketId, { provider })
      : { headSha: review.headSha || null, state: 'unsupported', checks: [] };
    const baseRequired = this.requiredChecks(requiredChecks);
    const combined = await this._combineCiChecks(projectId, ticketId, result, {
      headSha: review.headSha || null,
      requiredList: baseRequired,
    });
    const combinedChecks = Array.isArray(combined.result.checks)
      ? combined.result.checks
      : [];
    if (!supportsChecks && combinedChecks.length === 0) {
      const error = new ConflictError(
        'The Git provider cannot report required checks; merge is blocked');
      error.details = { reason: 'checks_unsupported' };
      throw error;
    }
    const evaluated = this.evaluateChecks(combined.result, {
      requireChecks,
      requiredChecks: combined.requiredList,
    });
    if (evaluated.state !== 'success') {
      const error = new ConflictError(
        `Required checks are not green (${evaluated.state})`);
      error.details = {
        reason: evaluated.reason || 'checks_not_green',
        state: evaluated.state,
        missing: evaluated.missing || [],
        checks: evaluated.checks || [],
      };
      throw error;
    }
    return evaluated;
  }

  async recordAudit({
    projectId,
    ticketId,
    review,
    checks,
    method,
    merged,
    actorId,
    approval,
    alreadyMerged = false,
    externalMerge = false,
    externalMergeDetails = null,
    reviewGate = null,
    mergeQueueId = null,
  }) {
    if (!this.events || typeof this.events.recordMerge !== 'function') {
      return { recorded: false, error: 'audit service unavailable' };
    }
    const allChecks = Array.isArray(checks && checks.checks) ? checks.checks : [];
    // Stable across retries and across a re-delivered request: the same merge
    // can never append a second audit.merge row.
    const dedupeKey = `merge:${projectId}:${review.number}:`
      + `${merged.sha || review.mergeCommitSha || review.headSha || ''}`;
    const payload = {
      provider: review.provider || null,
      prNumber: review.number,
      baseBranch: review.baseBranch || null,
      headSha: review.headSha || null,
      method,
      alreadyMerged,
      externalMerge,
      externalMergeDetails,
      reviewGate,
      checks: {
        required: checks.required,
        state: checks.state,
        total: allChecks.length,
        names: allChecks.slice(0, 50).map(check => check.name),
      },
      mergeCommitSha: merged.sha || null,
      mergeQueueId: mergeQueueId || null,
      approval,
    };

    let lastError = null;
    // The merge already happened; retry the append-only audit a few times
    // before surfacing the warning. The dedupe key makes the retry safe.
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await this.events.recordMerge({
          projectId,
          ticketId,
          actorType: 'human',
          actorId,
          reason: alreadyMerged
            ? (externalMerge
              ? 'review was merged externally; ticket reconciled'
              : 'review already merged; ticket reconciled')
            : 'review merged after human approval',
          beforeSha: review.baseSha || null,
          afterSha: merged.sha || review.headSha || null,
          prUrl: review.url || null,
          dedupeKey,
          payload,
        });
        return { recorded: true };
      } catch (error) {
        lastError = error;
      }
    }
    this.log.warn(
      `Merge audit event failed for ticket ${ticketId}: ${lastError.message}`);
    return { recorded: false, error: lastError.message };
  }

  recordMergeMetric(outcome, provider, startedAt) {
    try {
      this.metrics.recordMerge({
        outcome,
        provider: provider || 'unknown',
        durationSeconds: (Date.now() - startedAt) / 1000,
      });
    } catch (error) {
      this.log.warn(`Merge metric failed: ${error.message}`);
    }
  }

  async merge(projectId, ticketId, {
    method = null,
    expectedHeadSha = null,
    provider = null,
    actorId = null,
    requireChecks = null,
    requiredChecks = null,
    mergeQueueId = null,
    internalReconcile = false,
  } = {}) {
    const mergeMethod = this.resolveMethod(method);
    const pinnedHead = expectedHeadSha ? normalizeSha(expectedHeadSha, 'expected head SHA') : null;
    const startedAt = Date.now();

    let client;
    try {
      client = await this.pool.connect();
    } catch (error) {
      this.recordMergeMetric('failed', provider, startedAt);
      throw error;
    }
    let committed = false;
    let review;
    let checks;
    let merged;
    let approval = null;
    let alreadyMerged = false;
    let externalMerge = false;
    let externalMergeDetails = null;
    let reviewGate = null;
    try {
      await client.query('BEGIN');
      // One merge at a time per project. The lock is released on COMMIT or
      // ROLLBACK, so a failed merge cannot strand the queue.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `merge:${projectId}`,
      ]);

      const ticketResult = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [ticketId]
      );
      const ticket = ticketResult.rows[0];
      if (!ticket) throw new NotFoundError('Ticket not found');
      if (!ticket.pr_url) {
        throw new ValidationError('No review request is linked to this ticket');
      }
      review = await this.git.getReviewRequest(projectId, ticketId, { provider });
      if (!review) {
        throw new ValidationError('No review request is linked to this ticket');
      }
      // A provider override must not select a different repository whose PR
      // happens to share the ticket's review number.
      if (!sameReviewUrl(review.url, ticket.pr_url)) {
        const error = new ConflictError(
          'The selected provider review does not match the ticket PR');
        error.details = {
          reason: 'review_pr_mismatch',
          expectedPrUrl: ticket.pr_url,
          reviewUrl: review.url || null,
          provider: review.provider || provider || null,
        };
        throw error;
      }

      const mergedReview = review.merged === true || review.state === 'merged';
      if (mergedReview) {
        // A provider-merged review is accepted as done even when the merge
        // happened outside this backend. Record whether it matched the
        // approved head and why it is considered external; do not block
        // reconciliation on merge-only gates.
        alreadyMerged = true;
        externalMerge = await this._isExternalMerge(
          client, projectId, ticketId, review, { internalReconcile });
        externalMergeDetails = {
          observedHeadSha: review.headSha || null,
          approvedHeadSha: ticket.reviewed_sha || null,
          headMatched: Boolean(ticket.reviewed_sha && review.headSha
            && sameSha(ticket.reviewed_sha, review.headSha)),
        };
        const approvalResult = await client.query(
          `SELECT id, actor_type, actor_id, created_at
             FROM ticket_phases
            WHERE ticket_id = $1 AND to_phase = 'human_approval'
            ORDER BY created_at DESC, id DESC
            LIMIT 1`,
          [ticketId]
        );
        const approvalRow = approvalResult.rows?.[0] || null;
        approval = {
          phase: ticket.phase || null,
          reviewedSha: ticket.reviewed_sha || null,
          phaseHistory: approvalRow ? {
            id: approvalRow.id,
            actorType: approvalRow.actor_type,
            actorId: approvalRow.actor_id,
            at: approvalRow.created_at,
          } : null,
          mergeActorId: actorId == null ? null : String(actorId),
        };
        merged = {
          merged: true,
          sha: review.mergeCommitSha || null,
          method: mergeMethod,
        };
        checks = { required: false, state: 'skipped', checks: [] };
      } else {
        if (ticket.phase !== 'human_approval') {
          const error = new ConflictError(
            `Ticket must be in human_approval before merging (is ${ticket.phase})`);
          error.details = { phase: ticket.phase };
          throw error;
        }
        if (!ticket.reviewed_sha) {
          throw new ConflictError('The ticket has no approved review SHA');
        }

        const headSha = normalizeSha(review.headSha);
        if (!sameSha(ticket.reviewed_sha, headSha)) {
          const error = new ConflictError(
            'The review head moved since approval; re-review before merging');
          error.details = {
            approvedHeadSha: ticket.reviewed_sha,
            currentHeadSha: headSha,
          };
          throw error;
        }
        if (pinnedHead && !sameSha(pinnedHead, headSha)) {
          const error = new ConflictError(
            'expectedHeadSha does not match the current review head');
          error.details = { expectedHeadSha: pinnedHead, currentHeadSha: headSha };
          throw error;
        }

        // fg-51 FR7: the merge path re-checks the trace snapshot at the reviewed
        // head. A ticket approved under `warn`, a grandfathered ticket or a
        // waiver that expired since human_approval must not merge silently in
        // `enforce`; a stale snapshot is rejected in every mode via the details.
        const traceGate = await RequirementTraceService.assertGate(ticketId, {
          sha: ticket.reviewed_sha,
          actor: actorId == null
            ? { type: 'system' }
            : { type: 'user', userId: actorId, role: 'user' },
          db: client,
        });
        // The fg-36 merge rule is mode-independent: a snapshot computed for a
        // different head cannot approve this merge. A missing snapshot remains
        // grandfathered (NFR5); `assertGate` throws on gaps in `enforce`.
        if (traceGate && traceGate.stale) {
          const error = new ConflictError(
            'The requirement trace snapshot does not match the merge head');
          error.details = {
            reason: 'trace_stale',
            evidenceSha: traceGate.evidenceSha || null,
            headSha,
          };
          throw error;
        }

        const approvalResult = await client.query(
          `SELECT id, actor_type, actor_id, created_at
             FROM ticket_phases
            WHERE ticket_id = $1 AND to_phase = 'human_approval'
            ORDER BY created_at DESC, id DESC
            LIMIT 1`,
          [ticketId]
        );
        const approvalRow = approvalResult.rows[0] || null;
        approval = {
          phase: 'human_approval',
          reviewedSha: ticket.reviewed_sha,
          // The phase-history row records how the ticket entered
          // human_approval; it may be an automated fix escalation. The actual
          // human approval is the authenticated merge caller (`mergeActorId`).
          phaseHistory: approvalRow ? {
            id: approvalRow.id,
            actorType: approvalRow.actor_type,
            actorId: approvalRow.actor_id,
            at: approvalRow.created_at,
          } : null,
          mergeActorId: actorId == null ? null : String(actorId),
        };

        if (review.state !== 'open') {
          throw new ConflictError(`The review request is ${review.state}, not open`);
        }
        const mergeableState = String(review.mergeableState || '').toLowerCase();
        if (review.mergeable === false || NOT_MERGEABLE_STATES.has(mergeableState)) {
          const error = new ConflictError(
            `The review is not mergeable (${mergeableState || 'mergeable=false'})`);
          error.details = {
            reason: 'not_mergeable',
            mergeable: review.mergeable,
            mergeableState: review.mergeableState || null,
          };
          throw error;
        }

        if (this.reviewGate && typeof this.reviewGate.assertMergeable === 'function') {
          reviewGate = await this.reviewGate.assertMergeable(
            projectId, ticketId, headSha, { db: client });
        }
        checks = await this.gateChecks(projectId, ticketId, {
          provider,
          review,
          requireChecks,
          requiredChecks,
        });
        const caps = this.capabilities(review.provider || provider);
        if (!caps || !caps.supportsMerge) {
          const error = new ConflictError(
            'The Git provider does not support review merges');
          error.details = { reason: 'merge_unsupported' };
          throw error;
        }
        merged = await this.git.mergeReview(projectId, ticketId, {
          method: mergeMethod,
          expectedHeadSha: headSha,
          provider,
        });
      }

      // Keep the ticket cache honest even if the fg-63 webhook is delayed.
      await client.query(
        `UPDATE tickets
            SET pr_state = 'merged',
                external_merge = $2,
                updated_at = NOW()
          WHERE id = $1`,
        [ticketId, externalMerge === true]
      );
      await client.query('COMMIT');
      committed = true;
    } catch (error) {
      if (!committed) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          this.log.warn(`Merge rollback failed: ${rollbackError.message}`);
        }
      }
      this.recordMergeMetric(
        'failed',
        (review && review.provider) || provider,
        startedAt
      );
      throw error;
    } finally {
      client.release();
    }

    const audit = await this.recordAudit({
      projectId,
      ticketId,
      review,
      checks,
      method: mergeMethod,
      merged,
      actorId,
      approval,
      alreadyMerged,
      externalMerge,
      externalMergeDetails,
      reviewGate,
      mergeQueueId,
    });

    let ticketPhase = null;
    let phaseError = null;
    try {
      const transition = alreadyMerged
        && this.phase
        && typeof this.phase.reconcileMerged === 'function'
        ? await this.phase.reconcileMerged(ticketId, {
          actorType: 'human',
          actorId,
          metadata: {
            source: 'external_merge_reconcile',
            externalMerge,
            mergeCommitSha: merged.sha || null,
            reviewNumber: review.number,
            mergeMethod,
            observedHeadSha: review.headSha || null,
            approvedHeadSha: externalMergeDetails?.approvedHeadSha || null,
            headMatched: externalMergeDetails?.headMatched ?? null,
          },
        })
        : await this.phase.transition(
          ticketId,
          'done',
          'human',
          actorId,
          {
            mergeCommitSha: merged.sha || null,
            reviewNumber: review.number,
            mergeMethod,
            alreadyMerged,
          },
          // The merge path has already verified human approval, checks and
          // the pinned review head before calling the provider merge.
          { skipCompletionGate: true }
        );
      ticketPhase = transition && transition.toPhase ? transition.toPhase : 'done';
    } catch (error) {
      phaseError = error.message;
      this.log.warn(
        `Merge succeeded but ticket ${ticketId} could not move to done: ${error.message}`);
    }

    this.recordMergeMetric(
      alreadyMerged ? 'already_merged' : 'merged',
      review.provider || provider,
      startedAt
    );
    return {
      merged: true,
      alreadyMerged,
      externalMerge,
      externalMergeDetails,
      reviewGate,
      method: mergeMethod,
      reviewNumber: review.number,
      provider: review.provider || provider || null,
      headSha: review.headSha || null,
      mergeCommitSha: merged.sha || null,
      checks: {
        required: checks.required,
        state: checks.state,
        names: (checks.checks || []).map(check => check.name),
        // The normalized evidence (name/source/state/url) so the merge queue
        // records what was green, not only the summary names.
        evidence: checks.checks || [],
      },
      auditRecorded: audit.recorded,
      ticketPhase: ticketPhase || (alreadyMerged ? null : 'human_approval'),
      warning: phaseError || (audit.recorded ? null : `audit not recorded: ${audit.error}`),
    };
  }
}

const service = new MergeService();
module.exports = service;
module.exports.MergeService = MergeService;
module.exports.MERGE_METHODS = MERGE_METHODS;
