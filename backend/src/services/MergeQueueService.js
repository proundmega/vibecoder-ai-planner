const crypto = require('crypto');
const { pool, transaction } = require('../db');
const HarnessEventService = require('./HarnessEventService');
const HarnessMetrics = require('./HarnessMetrics');
const MergeabilityService = require('./MergeabilityService');
const MergeService = require('./MergeService');
const GitProjectService = require('./GitProjectService');
const PostMergeVerificationService = require('./PostMergeVerificationService');
const AutonomyPolicyService = require('./AutonomyPolicyService');
const { getCapabilities } = require('../providers/git/GitProvider');
const logger = require('../utils/logger');
const {
  AppError,
  ValidationError,
  NotFoundError,
  ConflictError,
  ReviewUpdateError,
  MergeBlockedError,
  MergeHeadMovedError,
  MergeQueueBusyError,
  MergeError,
} = require('../errors/HttpError');

/**
 * fg-36c: serialize merges per project in Postgres and gate every merge on the
 * reviewed head SHA plus the configured checks.
 *
 * The queue is explicit: only an authorized request enqueues, and no code path
 * merges on its own. A short transaction takes a per-project advisory lock,
 * reclaims an expired `merging` row, refuses to start while another merge is
 * active, and claims the oldest queued entry. The provider call runs outside
 * that transaction so the lock is not held across the network. A head that
 * moved after enqueue fails the entry; a newer commit is never merged by
 * accident.
 */

const ACTIVE = Object.freeze(['queued', 'merging']);
const MERGEABLE_STATES = new Set(['clean', 'behind', 'unstable']);
const RETRYABLE_STATES = new Set(['unknown']);
const METHODS = new Set(['squash', 'merge', 'rebase']);
const DEFAULT_LEASE_SECONDS = 15 * 60;
const MAX_PRIORITY = 1000;
const DEFAULT_WORKER_PROJECTS = 5;
const MAX_WORKER_PROJECTS = 20;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_MAX_ATTEMPTS = 10;
const DEFAULT_RETRY_BASE_SECONDS = 60;
const MIN_RETRY_BASE_SECONDS = 5;
const MAX_RETRY_BASE_SECONDS = 60 * 60;
const MAX_RETRY_DELAY_SECONDS = 60 * 60;

function sameSha(left, right) {
  if (left == null || right == null) return false;
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

function leaseSeconds() {
  const value = parseInt(process.env.MERGE_QUEUE_LEASE_SECONDS, 10);
  if (!Number.isFinite(value) || value < 30) return DEFAULT_LEASE_SECONDS;
  // A day is the upper bound: a longer lease would leave a crashed merge
  // blocking the project for too long.
  return Math.min(value, 24 * 60 * 60);
}

function maxAttempts() {
  const value = parseInt(process.env.MERGE_QUEUE_MAX_ATTEMPTS, 10);
  if (!Number.isFinite(value)) return DEFAULT_MAX_ATTEMPTS;
  return Math.max(1, Math.min(MAX_MAX_ATTEMPTS, value));
}

function retryBaseSeconds() {
  const value = parseInt(process.env.MERGE_QUEUE_RETRY_BASE_SECONDS, 10);
  if (!Number.isFinite(value)) return DEFAULT_RETRY_BASE_SECONDS;
  return Math.max(
    MIN_RETRY_BASE_SECONDS,
    Math.min(MAX_RETRY_BASE_SECONDS, value)
  );
}

function retryDelaySeconds(attempts) {
  const exponent = Math.max(0, (Number(attempts) || 1) - 1);
  return Math.min(
    MAX_RETRY_DELAY_SECONDS,
    retryBaseSeconds() * (2 ** exponent)
  );
}

function clampPriority(value) {
  if (!Number.isInteger(value)) return 0;
  return Math.max(-MAX_PRIORITY, Math.min(MAX_PRIORITY, value));
}

function normalizeChecksRequired(value) {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: Number(row.project_id),
    ticketId: Number(row.ticket_id),
    prNumber: row.pr_number == null ? null : Number(row.pr_number),
    provider: row.provider || null,
    headSha: row.head_sha,
    baseBranch: row.base_branch || null,
    baseSha: row.base_sha || null,
    mergeMethod: row.merge_method,
    priority: row.priority == null ? 0 : Number(row.priority),
    status: row.status,
    externalMerge: row.external_merge === true,
    checks: row.checks || null,
    mergeCommitSha: row.merge_commit_sha || null,
    retryable: row.retryable === true,
    attempts: row.attempts == null ? 0 : Number(row.attempts),
    nextAttemptAt: row.next_attempt_at || null,
    actorId: row.actor_id == null ? null : String(row.actor_id),
    errorCode: row.error_code || null,
    error: row.error || null,
    enqueuedAt: row.enqueued_at,
    updatedAt: row.updated_at,
    mergedAt: row.merged_at,
  };
}

const ENQUEUE_SQL = `INSERT INTO merge_queue
   (project_id, ticket_id, pr_number, provider, head_sha,
    base_branch, base_sha, merge_method, priority, actor_id, status)
 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'queued')
 RETURNING *`;

function enqueueParams({
  projectId,
  ticketId,
  review,
  providerId,
  requestedMethod,
  priority,
  actorId,
}) {
  return [
    projectId,
    ticketId,
    review.reviewNumber,
    providerId,
    review.headSha,
    review.baseBranch || null,
    review.baseSha || null,
    requestedMethod,
    clampPriority(priority),
    actorId == null ? null : String(actorId),
  ];
}

function queueLimit(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return 20;
  return Math.max(1, Math.min(100, parsed));
}

class MergeQueueService {
  constructor(options = {}) {
    this.mergeability = options.mergeability || MergeabilityService;
    this.merge = options.merge || MergeService;
    this.git = options.git || GitProjectService;
    this.verification = options.verification || PostMergeVerificationService;
    this.events = options.events || HarnessEventService;
    this.metrics = options.metrics || HarnessMetrics;
    this.db = options.db || { pool, transaction };
  }

  recordQueueMetric(outcome, provider) {
    try {
      this.metrics.recordQueueOutcome({ outcome, provider: provider || 'unknown' });
    } catch (error) {
      logger.warn(
        'Merge queue metric failed for {}: {}',
        outcome,
        error.message
      );
    }
  }

  async settings(projectId) {
    const { rows } = await this.db.pool.query(
      `SELECT merge_method, merge_require_checks, merge_checks_required
         FROM projects WHERE id = $1 AND deleted_at IS NULL`,
      [projectId]
    );
    if (!rows[0]) throw new NotFoundError('Project not found');
    return {
      mergeMethod: METHODS.has(rows[0].merge_method)
        ? rows[0].merge_method
        : 'squash',
      mergeRequireChecks: rows[0].merge_require_checks !== false,
      mergeChecksRequired: normalizeChecksRequired(rows[0].merge_checks_required),
    };
  }

  /**
   * Insert an idempotent queue entry. The reviewed head is read from the
   * provider and pinned; a caller-supplied expected head that no longer
   * matches is a 409. A terminal `merged` row for the same head is returned as
   * the same result, so retrying a request does not create history.
   *
   * fg-77 (fg-73 D2): a newer approved head supersedes a still-queued entry.
   * The supersede runs in one transaction that locks the ticket, re-checks the
   * `human_approval` phase and the approved head, cancels the queued row and
   * inserts the new one. An unapproved or in-flight request never cancels the
   * existing entry; `superseded` reports the cancelled row to the caller.
   */
  async enqueue(projectId, ticketId, {
    expectedHeadSha = null,
    provider = null,
    priority = 0,
    method = null,
    actorId = null,
  } = {}) {
    const review = await this.mergeability.check(projectId, ticketId, {
      provider,
    });
    if (!review || !review.reviewNumber || !review.headSha) {
      throw new ValidationError('No review request is linked to this ticket');
    }
    if (review.state === 'unsupported') {
      throw new ValidationError('The provider does not support review merges');
    }
    const mergedReview = review.state === 'merged' || review.merged === true;
    if (!mergedReview && expectedHeadSha && !sameSha(expectedHeadSha, review.headSha)) {
      throw new MergeHeadMovedError(
        'The review head moved; refresh and retry',
        { expectedHeadSha, headSha: review.headSha }
      );
    }

    const settings = await this.settings(projectId);
    const providerId = review.provider || provider || 'github';
    const capabilities = getCapabilities(providerId);
    if (capabilities.supportsMerge !== true) {
      throw new MergeBlockedError(
        `The ${capabilities.label} provider does not support merges`,
        { state: 'unsupported', provider: providerId }
      );
    }
    const requestedMethod = method == null || method === ''
      ? settings.mergeMethod
      : String(method).trim().toLowerCase();
    if (!METHODS.has(requestedMethod)) {
      throw new ValidationError(
        `merge method must be one of: ${[...METHODS].join(', ')}`);
    }
    if (Array.isArray(capabilities.mergeMethods)
        && !capabilities.mergeMethods.includes(requestedMethod)) {
      throw new MergeBlockedError(
        `The ${capabilities.label} provider does not support the `
          + `${requestedMethod} merge method`,
        {
          state: 'unsupported',
          provider: providerId,
          mergeMethod: requestedMethod,
        }
      );
    }

    const alreadyMerged = await this.db.pool.query(
      `SELECT * FROM merge_queue
        WHERE project_id = $1 AND pr_number = $2
          AND status = 'merged' AND head_sha = $3
        ORDER BY merged_at DESC LIMIT 1`,
      [projectId, review.reviewNumber, review.headSha]
    );
    if (alreadyMerged.rows[0]) {
      return {
        entry: mapRow(alreadyMerged.rows[0]),
        created: false,
        superseded: null,
      };
    }

    const active = await this.db.pool.query(
      `SELECT * FROM merge_queue
        WHERE ticket_id = $1 AND status IN ('queued', 'merging')
        ORDER BY enqueued_at DESC LIMIT 1`,
      [ticketId]
    );
    if (active.rows[0]) {
      const current = active.rows[0];
      if (sameSha(current.head_sha, review.headSha)) {
        return { entry: mapRow(current), created: false, superseded: null };
      }
      if (current.status !== 'queued') {
        throw new MergeQueueBusyError(
          'A merge is already in progress for a different head SHA',
          { entry: mapRow(current), headSha: review.headSha }
        );
      }
      // A supersede removes the old head, so the new review must be mergeable
      // and truly approved before it can replace a valid queued entry. The
      // phase/head check runs under the ticket lock inside supersedeQueued.
      if (review.state !== 'merged' && !MERGEABLE_STATES.has(review.state)) {
        throw new MergeBlockedError(
          `The review is ${review.state} and cannot be merged`,
          { state: review.state }
        );
      }
      return this.supersedeQueued({
        projectId,
        ticketId,
        review,
        providerId,
        requestedMethod,
        priority,
        actorId,
      });
    }

    try {
      const { rows } = await this.db.pool.query(
        ENQUEUE_SQL,
        enqueueParams({
          projectId,
          ticketId,
          review,
          providerId,
          requestedMethod,
          priority,
          actorId,
        })
      );
      return { entry: mapRow(rows[0]), created: true, superseded: null };
    } catch (error) {
      // A concurrent enqueue hit the partial unique index. Resolve it to the
      // same two outcomes as the pre-check above.
      if (error && error.code === '23505') {
        const current = await this.db.pool.query(
          `SELECT * FROM merge_queue
            WHERE ticket_id = $1 AND status IN ('queued', 'merging')
            ORDER BY enqueued_at DESC LIMIT 1`,
          [ticketId]
        );
        if (current.rows[0] && sameSha(current.rows[0].head_sha, review.headSha)) {
          return {
            entry: mapRow(current.rows[0]),
            created: false,
            superseded: null,
          };
        }
        throw new MergeQueueBusyError(
          'A merge is already queued or in progress for a different head SHA',
          { entry: mapRow(current.rows[0] || null), headSha: review.headSha }
        );
      }
      throw error;
    }
  }

  /**
   * fg-77: replace a still-queued entry with a newer approved head.
   *
   * One transaction locks the ticket, verifies the `human_approval` phase and
   * `reviewed_sha` against the new head, re-reads the active row under the same
   * lock, cancels it and inserts the new entry. An unapproved request or an
   * in-flight merge leaves the existing row untouched; an insert failure rolls
   * the cancel back.
   */
  async supersedeQueued({
    projectId,
    ticketId,
    review,
    providerId,
    requestedMethod,
    priority,
    actorId,
  }) {
    const params = enqueueParams({
      projectId,
      ticketId,
      review,
      providerId,
      requestedMethod,
      priority,
      actorId,
    });
    try {
      const result = await this.db.transaction(async (client) => {
        const ticket = await client.query(
          `SELECT phase, reviewed_sha FROM tickets
            WHERE id = $1 AND deleted_at IS NULL
            FOR UPDATE`,
          [ticketId]
        );
        if (!ticket.rows[0]) throw new NotFoundError('Ticket not found');
        const phase = ticket.rows[0].phase;
        const approvedHeadSha = ticket.rows[0].reviewed_sha;
        const mergedReview = review.state === 'merged' || review.merged === true;
        if (!mergedReview && phase !== 'human_approval') {
          const error = new ConflictError(
            `Ticket must be in human_approval before superseding a queued merge (is ${phase})`
          );
          error.details = { reason: 'phase_not_mergeable', phase };
          throw error;
        }
        if (!mergedReview && !sameSha(approvedHeadSha, review.headSha)) {
          const error = new ConflictError(
            'The review head is not the approved head; re-review before superseding the queued merge'
          );
          error.details = {
            reason: 'head_not_approved',
            approvedHeadSha: approvedHeadSha || null,
            headSha: review.headSha,
          };
          throw error;
        }

        const active = await client.query(
          `SELECT * FROM merge_queue
            WHERE ticket_id = $1 AND status IN ('queued', 'merging')
            ORDER BY enqueued_at DESC LIMIT 1
            FOR UPDATE`,
          [ticketId]
        );
        const current = active.rows[0];
        if (current && sameSha(current.head_sha, review.headSha)) {
          return {
            entry: mapRow(current),
            created: false,
            superseded: null,
          };
        }
        if (current && current.status !== 'queued') {
          throw new MergeQueueBusyError(
            'A merge is already in progress for a different head SHA',
            { entry: mapRow(current), headSha: review.headSha }
          );
        }

        let superseded = null;
        if (current) {
          const cancelled = await client.query(
            `UPDATE merge_queue
                SET status = 'cancelled',
                    error_code = 'QUEUE_SUPERSEDED',
                    error = $2,
                    updated_at = NOW()
              WHERE id = $1 AND status = 'queued'
              RETURNING *`,
            [
              current.id,
              `Superseded by a newer approval for head ${review.headSha}`,
            ]
          );
          if (!cancelled.rows[0]) {
            throw new MergeQueueBusyError(
              'A merge is already in progress for a different head SHA',
              { entry: mapRow(current), headSha: review.headSha }
            );
          }
          superseded = mapRow(cancelled.rows[0]);
        }

        const { rows } = await client.query(ENQUEUE_SQL, params);
        return { entry: mapRow(rows[0]), created: true, superseded };
      });
      if (result.superseded) {
        await this._emitSuperseded(result.superseded, result.entry, actorId);
      }
      return result;
    } catch (error) {
      // The transaction rolled back, including a cancelled row. Resolve a
      // concurrent same-head insert to the active row; anything else is busy.
      if (error && error.code === '23505') {
        const current = await this.db.pool.query(
          `SELECT * FROM merge_queue
            WHERE ticket_id = $1 AND status IN ('queued', 'merging')
            ORDER BY enqueued_at DESC LIMIT 1`,
          [ticketId]
        );
        if (current.rows[0] && sameSha(current.rows[0].head_sha, review.headSha)) {
          return {
            entry: mapRow(current.rows[0]),
            created: false,
            superseded: null,
          };
        }
        throw new MergeQueueBusyError(
          'A merge is already in progress for a different head SHA',
          { entry: mapRow(current.rows[0] || null), headSha: review.headSha }
        );
      }
      throw error;
    }
  }

  /**
   * Claim one queued entry under the per-project advisory lock. An expired
   * `merging` row is reconciled by `reconcileStale` (outside this transaction,
   * because it calls the provider); a live one means the project is busy. The
   * caller performs the provider merge after this transaction commits.
   */
  async claimNext(projectId, { queueId = null } = {}) {
    return this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [projectId]);
      const busy = await client.query(
        `SELECT id FROM merge_queue
          WHERE project_id = $1 AND status = 'merging' LIMIT 1`,
        [projectId]
      );
      if (busy.rows[0]) {
        return {
          row: null,
          reason: 'busy',
          stale: [],
        };
      }
      const params = [projectId];
      let target = '';
      if (queueId != null) {
        params.push(queueId);
        target = 'AND id = $2::uuid';
      }
      const next = await client.query(
        `SELECT * FROM merge_queue
          WHERE project_id = $1 AND status = 'queued'
            AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
            ${target}
          ORDER BY priority DESC, enqueued_at ASC
          LIMIT 1 FOR UPDATE SKIP LOCKED`,
        params
      );
      if (!next.rows[0]) {
        return {
          row: null,
          reason: 'empty',
          stale: [],
        };
      }
      const claimed = await client.query(
        `UPDATE merge_queue
            SET status = 'merging',
                attempts = attempts + 1,
                next_attempt_at = NULL,
                updated_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [next.rows[0].id]
      );
      return {
        row: claimed.rows[0],
        reason: null,
        stale: [],
      };
    });
  }

  /**
   * fg-68 (fg-36 D12): confirm the provider before failing an expired merge.
   * Expired rows are re-claimed with `FOR UPDATE SKIP LOCKED` and a refreshed
   * lease, then checked against the pinned review head. A real merge is
   * recorded (and the ticket finalized when it is still awaiting approval);
   * an unmerged attempt fails; an unreadable provider is retried next sweep.
   */
  async reconcileStale({ projectId = null, limit = 5 } = {}) {
    const lease = leaseSeconds();
    const traceId = crypto.randomUUID();
    const capped = Math.max(
      1,
      Math.min(50, Math.floor(Number(limit)) || 5)
    );
    const params = [lease, capped];
    let projectFilter = '';
    if (projectId != null) {
      params.push(Number(projectId));
      projectFilter = 'AND project_id = $3';
    }
    const { rows } = await this.db.pool.query(
      `WITH stale AS (
         SELECT id FROM merge_queue
          WHERE status = 'merging'
            AND updated_at < NOW() - make_interval(secs => $1)
            ${projectFilter}
          ORDER BY updated_at ASC
          LIMIT $2
          FOR UPDATE SKIP LOCKED
       )
       UPDATE merge_queue q
          SET updated_at = NOW()
         FROM stale
        WHERE q.id = stale.id
        RETURNING q.*`,
      params
    );
    const summary = {
      processed: 0,
      merged: 0,
      failed: 0,
      errors: 0,
      entries: [],
    };
    for (const row of rows) {
      summary.processed += 1;
      try {
        const outcome = await this._reconcileEntry(row);
        if (outcome.status === 'merged') summary.merged += 1;
        if (outcome.status === 'failed') summary.failed += 1;
        if (outcome.status === 'error') summary.errors += 1;
        const entry = mapRow(outcome.row || row);
        summary.entries.push({
          entry,
          status: outcome.status,
          warning: outcome.warning || null,
          error: outcome.error || null,
        });
        await this._emitReconciled(entry, outcome, traceId);
      } catch (error) {
        summary.errors += 1;
        logger.warn(
          'Merge queue reconciliation failed for {}: {}',
          row.id,
          error.message
        );
        const entry = mapRow(row);
        summary.entries.push({
          entry,
          status: 'error',
          error: error.message,
        });
        await this._emitReconciled(entry, { status: 'error' }, traceId);
      }
    }
    return summary;
  }

  /**
   * Best-effort observability for fg-68 D2. The queue row is authoritative; a
   * failed append must not turn a successful reconciliation into a sweep error
   * or force a second provider call.
   */
  async _emitReconciled(entry, outcome, traceId) {
    if (!this.events || typeof this.events.emit !== 'function') return;
    try {
      await this.events.emit({
        eventId: crypto.randomUUID(),
        traceId,
        projectId: entry.projectId,
        ticketId: entry.ticketId,
        type: 'merge_queue.reconciled',
        payload: {
          mergeQueueId: entry.id,
          provider: entry.provider,
          prNumber: entry.prNumber,
          headSha: entry.headSha,
          outcome: outcome.status,
          // An `error` outcome did not change the row, so an earlier attempt's
          // code (left by a retryable failure) would be misleading.
          errorCode: outcome.status === 'error' ? null : (entry.errorCode || null),
          warning: Boolean(outcome.warning),
        },
      });
    } catch (error) {
      logger.warn(
        'Merge queue {} reconciled but the event could not be recorded: {}',
        entry.id,
        error.message
      );
    }
  }

  /**
   * Best-effort observability for fg-77 D1. The queue rows and ticket phase
   * history are authoritative; a failed append must not turn a committed
   * supersede into an error for the caller.
   */
  async _emitSuperseded(superseded, entry, actorId) {
    if (!this.events || typeof this.events.emit !== 'function') return;
    try {
      await this.events.emit({
        eventId: crypto.randomUUID(),
        traceId: crypto.randomUUID(),
        projectId: entry.projectId,
        ticketId: entry.ticketId,
        type: 'merge_queue.superseded',
        payload: {
          oldMergeQueueId: superseded.id,
          newMergeQueueId: entry.id,
          oldHeadSha: superseded.headSha,
          newHeadSha: entry.headSha,
          provider: entry.provider,
          prNumber: entry.prNumber,
          actorId: actorId == null ? null : String(actorId),
        },
      });
    } catch (error) {
      logger.warn(
        'Merge queue {} superseded {} but the event could not be recorded: {}',
        entry.id,
        superseded.id,
        error.message
      );
    }
  }

  async _reconcileEntry(row) {
    const entry = mapRow(row);
    let review;
    try {
      review = await this.git.getReviewRequestByNumber(
        entry.projectId,
        entry.prNumber,
        { provider: entry.provider }
      );
    } catch (error) {
      logger.warn(
        'Merge queue {} could not read review {}: {}',
        entry.id,
        entry.prNumber,
        error.message
      );
      return { status: 'error', row, error: error.message };
    }
    if (!review || !review.headSha) {
      logger.warn('Merge queue {} has no readable review head', entry.id);
      return { status: 'error', row, error: 'The review head could not be read' };
    }
    const mergedReview = review.merged === true || review.state === 'merged';
    if (!mergedReview && !sameSha(review.headSha, entry.headSha)) {
      const failed = await this.markFailed(
        entry.id,
        'MERGE_HEAD_MOVED',
        'The merge attempt exceeded its lease and the review head moved; enqueue the new head'
      );
      return { status: 'failed', row: failed };
    }
    if (!mergedReview) {
      const failed = await this.markFailed(
        entry.id,
        'MERGE_TIMEOUT',
        'The merge attempt exceeded its lease and the provider confirmed it was not merged'
      );
      return { status: 'failed', row: failed };
    }

    let merge = null;
    let warning = null;
    try {
      const ticket = await this.db.pool.query(
        'SELECT phase FROM tickets WHERE id = $1 AND deleted_at IS NULL',
        [entry.ticketId]
      );
      const phase = ticket.rows[0] ? ticket.rows[0].phase : null;
      // A provider-merged review is reconciled by MergeService regardless of
      // the ticket's prior phase (internal reconciliation moves it to done).
      // Terminal tickets are already finalized and need no second merge call.
      if (phase !== 'done' && phase !== 'deployed') {
        const settings = await this.settings(entry.projectId);
        merge = await this.merge.merge(entry.projectId, entry.ticketId, {
          method: entry.mergeMethod,
          expectedHeadSha: entry.headSha,
          provider: entry.provider,
          actorId: entry.actorId,
          requireChecks: settings.mergeRequireChecks,
          requiredChecks: settings.mergeChecksRequired,
          mergeQueueId: entry.id,
          internalReconcile: sameSha(review.headSha, entry.headSha),
        });
      }
    } catch (error) {
      warning = `Queue row ${entry.id} merged but ticket ${entry.ticketId} could not be finalized: ${error.message}`;
      logger.warn(warning);
    }

    const mergeCommitSha = (merge && merge.mergeCommitSha)
      || review.mergeCommitSha
      || null;
    const updated = await this.markMerged(entry.id, mergeCommitSha, {
      checks: merge && merge.checks ? merge.checks : null,
      baseSha: review.baseSha || entry.baseSha,
      externalMerge: merge?.externalMerge === true,
    });
    let verification = null;
    try {
      verification = await this.verification.start({
        projectId: entry.projectId,
        ticketId: entry.ticketId,
        mergeQueueId: entry.id,
        provider: entry.provider,
        mergeCommitSha,
        baseBranch: review.baseBranch || entry.baseBranch,
        actorId: entry.actorId,
      });
    } catch (error) {
      warning = warning || `Queue row ${entry.id} merged but verification could not start: ${error.message}`;
      logger.warn(
        `Post-merge verification could not start for reconciled queue ${entry.id}: ${error.message}`
      );
    }
    await this.maybeSampleCompletedAutonomyMerge(entry, {
      mergeCommitSha: mergeCommitSha || updated?.merge_commit_sha || null,
      verification,
      checks: merge && merge.checks ? merge.checks : null,
      provider: entry.provider,
    });
    return {
      status: 'merged',
      row: updated,
      merge,
      verification,
      warning,
    };
  }

  /**
   * Process at most one entry. It never throws for a merge verdict: the typed
   * error is returned with the failed entry, so a caller that enqueued another
   * ticket does not receive someone else's failure.
   */
  async processNext(projectId, {
    provider = null,
    queueId = null,
    skipAutonomySample = false,
  } = {}) {
    // fg-68: confirm an expired attempt before letting it block the project.
    // A provider/DB error here must not prevent a normal claim attempt.
    let reconciliation = null;
    try {
      reconciliation = await this.reconcileStale({ projectId, limit: 1 });
    } catch (error) {
      logger.warn(
        `Merge queue reconciliation failed for project ${projectId}: ${error.message}`);
    }
    const claim = await this.claimNext(projectId, { queueId });
    if (!claim.row) {
      return {
        processed: false,
        reason: claim.reason,
        stale: claim.stale,
        reconciliation,
      };
    }
    const entry = mapRow(claim.row);
    let merged = null;
    try {
      const settings = await this.settings(projectId);
      // fg-139 NFR6: a queued autonomy merge checks the effective kill switch
      // before reading the provider review. A flip while queued stops the
      // merge without a provider read or merge call; the decision is linked
      // only once the review checks pass below.
      const autonomy = await this.findAutonomyDecision(entry);
      if (autonomy) {
        const kill = await AutonomyPolicyService.killSwitchState(projectId);
        if (kill.active) {
          const error = new MergeBlockedError(
            'The autonomy kill switch stopped this queued merge',
            { state: 'kill_switch' }
          );
          error.code = 'KILL_SWITCH';
          throw error;
        }
      }
      const review = await this.mergeability.check(
        projectId, entry.ticketId, { provider: entry.provider || provider });
      if (!review || !review.headSha) {
        throw new MergeError('The review head could not be read', {
          retryable: true,
        });
      }
      if (review.reviewNumber != null
          && Number(review.reviewNumber) !== Number(entry.prNumber)) {
        throw new MergeBlockedError(
          'The ticket now links a different review request; enqueue it',
          {
            state: 'stale',
            expectedPrNumber: entry.prNumber,
            reviewNumber: review.reviewNumber,
          }
        );
      }
      const mergedReview = review.state === 'merged' || review.merged === true;
      if (!mergedReview && !sameSha(review.headSha, entry.headSha)) {
        throw new MergeHeadMovedError(
          'The review head moved after it was queued; enqueue the new head',
          { expectedHeadSha: entry.headSha, headSha: review.headSha }
        );
      }
      // `merged` is not a mergeable state, but it must reach MergeService so
      // provider-merged reviews (including moved-head external merges) are
      // reconciled.
      if (review.state !== 'merged' && !MERGEABLE_STATES.has(review.state)) {
        throw new MergeBlockedError(
          `The review is ${review.state} and cannot be merged`,
          {
            state: review.state,
            retryable: RETRYABLE_STATES.has(review.state),
          }
        );
      }

      if (autonomy && !autonomy.merge_queue_id) {
        try {
          await this.linkAutonomyDecision(autonomy.id, entry.id);
        } catch (error) {
          logger.warn(
            `Could not link autonomy decision to queue entry ${entry.id}: ${error.message}`);
        }
      }

      // MergeService owns the human-approval gate, the approved head, the PR
      // binding, the project check gate, the provider merge, the audit event
      // and the ticket -> done transition. The queue owns ordering and the
      // pinned head; the project policy is passed through so both use one
      // gate and the audit records the same evidence.
      merged = await this.merge.merge(projectId, entry.ticketId, {
        method: entry.mergeMethod,
        expectedHeadSha: entry.headSha,
        provider: entry.provider || provider,
        actorId: entry.actorId,
        requireChecks: settings.mergeRequireChecks,
        requiredChecks: settings.mergeChecksRequired,
        mergeQueueId: entry.id,
      });
      const row = await this.markMerged(entry.id, merged.mergeCommitSha || null, {
        checks: merged.checks || null,
        baseSha: review.baseSha,
        externalMerge: merged.externalMerge === true,
      });
      // fg-36d1: a confirmed merge may start post-merge verification. A
      // verifier failure must never undo or fail the merge.
      let verification = null;
      try {
        verification = await this.verification.start({
          projectId,
          ticketId: entry.ticketId,
          mergeQueueId: entry.id,
          provider: entry.provider || provider,
          mergeCommitSha: merged.mergeCommitSha || null,
          baseBranch: review.baseBranch || entry.baseBranch,
          actorId: entry.actorId,
        });
      } catch (error) {
        logger.warn(
          `Post-merge verification could not start for ticket ${entry.ticketId}: ${error.message}`);
      }
      if (!skipAutonomySample && autonomy) {
        await this.maybeSampleCompletedAutonomyMerge(entry, {
          mergeCommitSha: merged.mergeCommitSha || row?.merge_commit_sha || null,
          verification,
          checks: merged.checks || null,
          provider: entry.provider || provider || null,
          autonomyDecision: autonomy,
        });
      }
      return {
        processed: true,
        merged: true,
        entry: mapRow(row),
        checks: merged.checks || null,
        merge: merged,
        verification,
        reconciliation,
      };
    } catch (error) {
      const failure = error instanceof AppError
        ? error
        : new MergeError(
          error && error.message ? error.message : 'The merge failed',
          // An unknown error is a bug or an unwrapped provider failure, not a
          // reason to retry automatically; the provider wrappers classify the
          // retryable cases explicitly.
          { retryable: false }
        );
      if (merged) {
        // MergeService confirmed the merge. A recording failure must not mark
        // the merge failed; report the evidence. A lost lease or DB failure
        // leaves the row `merging` for fg-68's provider-confirmation reconciler.
        return {
          processed: true,
          merged: true,
          entry,
          error: failure,
          merge: merged,
          reconciliation,
        };
      }
      const checks = failure.details
        && (failure.details.checks
          || failure.details.missing
          || failure.details.failing
          || failure.details.pending
          || failure.details.noEvidence)
        ? failure.details
        : null;
      const retryable = failure.details
        ? failure.details.retryable === true
        : false;
      const code = failure.code || 'MERGE_FAILED';
      const message = failure.message || 'The merge failed';
      if (retryable && entry.attempts < maxAttempts()) {
        const delaySeconds = retryDelaySeconds(entry.attempts);
        const requeued = await this.markRetry(entry.id, code, message, {
          checks,
          delaySeconds,
        });
        if (requeued) {
          return {
            processed: true,
            entry: mapRow(requeued),
            error: failure,
            retryScheduled: true,
            retryDelaySeconds: delaySeconds,
            reconciliation,
          };
        }
      }
      const row = await this.markFailed(
        entry.id,
        code,
        message,
        { checks, retryable }
      );
      return {
        processed: true,
        entry: mapRow(row),
        error: failure,
        reconciliation,
      };
    }
  }

  /**
   * fg-118 (fg-82 D3): clear a queued entry's backoff and process that entry.
   * Only a queued row can be forced; a terminal or active row must use the
   * normal re-enqueue/reconcile path.
   *
   * fg-120 (fg-118 D1): a successful force appends one best-effort
   * `merge_queue.forced` event so the human bypass is attributable even when
   * the subsequent merge gate blocks or the merge fails.
   */
  async forceNow(projectId, queueId, { provider = null, actorId = null } = {}) {
    const cleared = await this.db.pool.query(
      `UPDATE merge_queue
          SET next_attempt_at = NULL,
              updated_at = NOW()
        WHERE id = $1 AND project_id = $2 AND status = 'queued'
        RETURNING id, project_id, ticket_id, pr_number, provider, head_sha,
                  attempts`,
      [queueId, projectId]
    );
    if (!cleared.rows[0]) {
      const existing = await this.db.pool.query(
        `SELECT status FROM merge_queue
          WHERE id = $1 AND project_id = $2`,
        [queueId, projectId]
      );
      if (!existing.rows[0]) {
        throw new NotFoundError('Merge queue entry not found');
      }
      throw new MergeBlockedError(
        `The merge queue entry is ${existing.rows[0].status} and cannot be forced`,
        { state: existing.rows[0].status }
      );
    }
    await this._emitForced(mapRow(cleared.rows[0]), actorId);
    // fg-118: an accelerated retry still consumes one normal attempt through
    // claimNext; the clear above does not reset attempts, so the normal cap
    // still terminates an entry that is already near MERGE_QUEUE_MAX_ATTEMPTS.
    return this.processNext(projectId, { provider, queueId });
  }

  /**
   * Best-effort observability for fg-120. The queue row is authoritative and
   * the force already happened, so a failed append must not change the result
   * or block the merge gate.
   */
  async _emitForced(entry, actorId) {
    if (!this.events || typeof this.events.emit !== 'function') return;
    try {
      await this.events.emit({
        eventId: crypto.randomUUID(),
        traceId: crypto.randomUUID(),
        projectId: entry.projectId,
        ticketId: entry.ticketId,
        type: 'merge_queue.forced',
        payload: {
          mergeQueueId: entry.id,
          provider: entry.provider,
          prNumber: entry.prNumber,
          headSha: entry.headSha,
          attempts: entry.attempts,
          actorId: actorId == null ? null : String(actorId),
        },
      });
    } catch (error) {
      logger.warn(
        'Merge queue {} was forced but the event could not be recorded: {}',
        entry.id,
        error.message
      );
    }
  }

  /**
   * Enqueue and make one processing pass. The returned entry may still be
   * `queued` when another merge is active; the caller polls the queue or calls
   * `processNext` again once the active entry finishes.
   */
  async request(projectId, ticketId, options = {}) {
    // fg-68: clear an expired attempt before the active-row check, so a stale
    // row (including one for a different head) cannot block this request.
    try {
      await this.reconcileStale({ projectId, limit: 1 });
    } catch (error) {
      logger.warn(
        `Merge queue reconciliation failed for project ${projectId}: ${error.message}`);
    }
    const { entry, superseded } = await this.enqueue(
      projectId, ticketId, options);
    if (options.autonomyDecisionId && entry && entry.id) {
      try {
        await this.linkAutonomyDecision(options.autonomyDecisionId, entry.id);
      } catch (error) {
        logger.warn(
          `Could not pre-link autonomy decision to queue entry ${entry.id}: ${error.message}`);
      }
    }
    if (entry.status === 'merged') {
      return { entry, queued: false, superseded };
    }
    if (entry.status === 'failed') {
      throw this.errorFor(entry);
    }

    const result = await this.processNext(projectId, {
      provider: options.provider,
      // AutoMergeService samples the completed synchronous merge with the full
      // gate evidence it already holds; queued completions are sampled by the
      // queue worker hook below.
      skipAutonomySample: Boolean(options.autonomyDecisionId),
    });
    if (result.processed && result.entry && result.entry.id === entry.id) {
      if (result.error) throw result.error;
      return {
        entry: result.entry,
        queued: false,
        superseded,
        checks: result.checks,
        merge: result.merge || null,
        verification: result.verification || null,
      };
    }

    const current = await this.get(projectId, entry.id);
    if (current.status === 'merged') {
      return { entry: current, queued: false, superseded };
    }
    if (current.status === 'failed') {
      throw this.errorFor(current);
    }
    return {
      entry: current,
      queued: current.status === 'queued' || current.status === 'merging',
      superseded,
    };
  }

  /**
   * fg-73 (fg-36 D14): pick the projects with a queued entry, oldest first.
   * The worker is deliberately project-scoped so one busy/large project cannot
   * starve the rest in a single tick.
   */
  async dueProjects({ limit = DEFAULT_WORKER_PROJECTS } = {}) {
    const capped = Math.max(
      1,
      Math.min(
        MAX_WORKER_PROJECTS,
        Math.floor(Number(limit)) || DEFAULT_WORKER_PROJECTS
      )
    );
    const { rows } = await this.db.pool.query(
      `SELECT project_id, MIN(enqueued_at) AS due_at
         FROM merge_queue
        WHERE status = 'queued'
          AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
        GROUP BY project_id
        ORDER BY due_at ASC
        LIMIT $1`,
      [capped]
    );
    return rows.map(row => Number(row.project_id));
  }

  /**
   * fg-73: one opt-in worker pass. Each due project goes through the normal
   * `processNext` path (stale reconciliation, approval, checks, provider merge,
   * audit, ticket transition); an exception in one project does not stop the
   * others.
   */
  async processDue({ limit = DEFAULT_WORKER_PROJECTS } = {}) {
    const projects = await this.dueProjects({ limit });
    const summary = {
      projects: projects.length,
      processed: 0,
      merged: 0,
      retried: 0,
      failed: 0,
      errors: 0,
      results: [],
    };
    for (const projectId of projects) {
      try {
        const result = await this.processNext(projectId);
        if (result.processed) summary.processed += 1;
        if (result.merged) summary.merged += 1;
        // A retryable failure is not terminal; it is counted separately from
        // a failed merge. A confirmed merge whose recording failed still
        // merged, so it is not counted as failed either.
        if (result.retryScheduled) summary.retried += 1;
        else if (result.error && !result.merged) summary.failed += 1;
        summary.results.push({
          projectId,
          processed: result.processed === true,
          merged: result.merged === true,
          retryScheduled: result.retryScheduled === true,
          reason: result.reason || null,
          entryId: result.entry ? result.entry.id : null,
          error: result.error ? result.error.message : null,
        });
      } catch (error) {
        summary.errors += 1;
        summary.results.push({
          projectId,
          processed: false,
          merged: false,
          reason: 'error',
          entryId: null,
          error: error.message,
        });
        logger.error(
          'Merge queue worker failed for project {}: {}',
          projectId,
          error.message
        );
      }
    }
    return summary;
  }

  errorFor(entry) {
    const details = { entry, checks: entry.checks };
    if (entry.errorCode === 'MERGE_HEAD_MOVED') {
      return new MergeHeadMovedError(
        entry.error || 'The review head moved; refresh and retry', details);
    }
    if (entry.errorCode === 'MERGE_TIMEOUT') {
      return new MergeBlockedError(
        entry.error || 'The merge attempt exceeded its lease',
        { ...details, state: 'timeout' });
    }
    if (entry.errorCode === 'MERGE_BLOCKED') {
      return new MergeBlockedError(
        entry.error || 'The review cannot be merged',
        { ...details, state: 'failed', retryable: entry.retryable === true });
    }
    if (entry.errorCode === 'CONFLICT') {
      const error = new ConflictError(
        entry.error || 'The review cannot be merged');
      error.details = { ...details, state: 'failed' };
      return error;
    }
    if (entry.errorCode === 'VALIDATION_ERROR') {
      return new ValidationError(entry.error || 'The merge request is invalid');
    }
    if (entry.errorCode === 'REVIEW_UPDATE_FAILED') {
      return new ReviewUpdateError(
        entry.error || 'The review could not be merged',
        { retryable: entry.retryable === true }
      );
    }
    return new MergeError(entry.error || 'The review could not be merged', {
      retryable: entry.retryable === true,
      checks: entry.checks,
    });
  }

  async markMerged(id, mergeCommitSha, {
    checks = null,
    baseSha = null,
    externalMerge = false,
  } = {}) {
    const { rows } = await this.db.pool.query(
      `UPDATE merge_queue
          SET status = 'merged',
              merge_commit_sha = $2,
              base_sha = COALESCE($3, base_sha),
              checks = $4::jsonb,
              external_merge = $5,
              error_code = NULL,
              error = NULL,
              retryable = FALSE,
              next_attempt_at = NULL,
              updated_at = NOW(),
              merged_at = NOW()
        WHERE id = $1 AND status = 'merging'
        RETURNING *`,
      [
        id,
        mergeCommitSha || null,
        baseSha,
        checks ? JSON.stringify(checks) : null,
        externalMerge === true,
      ]
    );
    if (rows[0]) {
      this.recordQueueMetric('merged', rows[0].provider);
      await this.recordAutonomyMerge(rows[0]);
      return rows[0];
    }
    // The row was reclaimed or already recorded by another attempt. Never
    // overwrite a terminal row; return it as it stands for the caller.
    const current = await this.db.pool.query(
      'SELECT * FROM merge_queue WHERE id = $1', [id]);
    if (!current.rows[0]) throw new NotFoundError('Merge queue entry not found');
    logger.warn('Merge queue row {} was not merging when recording; kept status {}',
      id, current.rows[0].status);
    return current.rows[0];
  }

  async linkAutonomyDecision(decisionId, queueId) {
    if (!decisionId || !queueId) return;
    await this.db.pool.query(
      `UPDATE autonomy_decisions
          SET merge_queue_id = COALESCE(merge_queue_id, $2)
        WHERE id = $1`,
      [decisionId, queueId]
    );
  }

  /**
   * Find the autonomy `allow` decision that owns this queue entry. The
   * queue-id link is preferred; the ticket/head fallback covers a worker
   * racing the requester's link.
   */
  async findAutonomyDecision(entry) {
    if (!entry || !entry.id) return null;
    const { rows } = await this.db.pool.query(
      `SELECT id, merge_queue_id, ticket_id, assessment_id, mode, decision,
              reasons, reviewed_sha, policy_template, risk_tier, evidence_snapshot
         FROM autonomy_decisions
        WHERE mode = 'auto_merge_low_risk'
          AND decision = 'allow'
          AND (merge_queue_id = $1
               OR (merge_queue_id IS NULL
                   AND ticket_id = $2
                   AND reviewed_sha = $3))
        ORDER BY (merge_queue_id = $1) DESC, created_at DESC
        LIMIT 1`,
      [entry.id, entry.ticketId, entry.headSha]
    );
    return rows[0] || null;
  }

  /**
   * fg-156: persist an audit sample once a queued auto-merge actually
   * completes (never before merge completion, so the immutable packet has the
   * merge SHA and verification status). AutoMergeService handles the
   * synchronous path with richer caller-side gate evidence.
   */
  async maybeSampleCompletedAutonomyMerge(entry, {
    mergeCommitSha = null,
    verification = null,
    checks = null,
    provider = null,
    autonomyDecision = null,
  } = {}) {
    try {
      if (!entry || !entry.id || !entry.ticketId) return null;
      const allow = autonomyDecision || await this.findAutonomyDecision(entry);
      if (!allow || !allow.id) return null;
      const policy = await AutonomyPolicyService.getProjectPolicy(entry.projectId);
      if (!policy || policy.templateEnabled !== true) return null;
      const AutonomySamplingService = require('./AutonomySamplingService');
      const decisionRow = allow.reasons !== undefined
        ? allow
        : (await this.db.pool.query(
          `SELECT id, ticket_id, assessment_id, mode, decision, reasons,
                  reviewed_sha, merge_queue_id, policy_template, risk_tier,
                  evidence_snapshot
             FROM autonomy_decisions
            WHERE id = $1`,
          [allow.id]
        )).rows?.[0];
      if (!decisionRow) return null;
      let snapshot = decisionRow.evidence_snapshot ?? null;
      if (typeof snapshot === 'string') {
        try {
          snapshot = JSON.parse(snapshot);
        } catch {
          snapshot = null;
        }
      }
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        snapshot = {};
      }
      let assessment = snapshot.assessment || null;
      if (!assessment && decisionRow.assessment_id) {
        try {
          assessment = (await this.db.pool.query(
            `SELECT effort, risk, confidence, band, estimator_model
               FROM ticket_assessments WHERE id = $1`,
            [decisionRow.assessment_id]
          )).rows?.[0] || null;
        } catch {
          assessment = null;
        }
      }
      const reviewedSha = decisionRow.reviewed_sha || entry.headSha || null;
      let attestation = snapshot.attestation || null;
      if (!attestation && reviewedSha) {
        try {
          const ReviewGateService = require('./ReviewGateService');
          attestation = await ReviewGateService.evaluate(
            entry.projectId, entry.ticketId, reviewedSha
          );
        } catch {
          attestation = null;
        }
      }
      let checksSummary = snapshot.checks || null;
      if (!checksSummary && checks && typeof checks === 'object') {
        const rawState = String(checks.state || '').toLowerCase();
        const state = rawState || 'missing';
        checksSummary = {
          state,
          headSha: entry.headSha || reviewedSha,
          requiredChecksOk: state === 'success' || state === 'skipped',
        };
      }
      const riskTier = decisionRow.risk_tier || snapshot.riskTier || null;
      const templateName = decisionRow.policy_template
        || snapshot.template || policy.policyTemplate || null;
      const risk = riskTier || templateName
        ? {
          tier: riskTier,
          template: templateName,
          reasons: Array.isArray(snapshot.reasons) ? snapshot.reasons : [],
        }
        : null;
      return await AutonomySamplingService.maybeCreateSampleForDecision({
        decisionId: allow.id,
        projectId: entry.projectId,
        ticketId: entry.ticketId,
        policy,
        decision: 'merged',
        risk,
        evidenceInputs: {
          decision: {
            id: allow.id,
            mode: policy.mode,
            decision: 'merged',
            reasons: Array.isArray(decisionRow.reasons) ? decisionRow.reasons : [],
            reviewed_sha: reviewedSha,
            reviewedSha,
          },
          risk,
          assessment,
          attestation,
          checks: checksSummary,
          diff: snapshot.diff || null,
          merge: {
            queueId: entry.id,
            mergeCommitSha,
            reviewedSha,
            provider: provider || entry.provider || null,
          },
          verification: verification || null,
        },
        actorType: 'agent',
        actorId: null,
      });
    } catch (error) {
      logger.warn(
        `Autonomy sample selection for completed merge ${entry?.id || 'unknown'} failed: ${error.message}`
      );
      return null;
    }
  }

  /**
   * fg-139: a queued auto-merge records its merged decision once the queue
   * completes it. Best effort and additive; non-autonomy merges are untouched.
   */
  async recordAutonomyMerge(entry) {
    if (!entry || !entry.id) return;
    try {
      await this.db.pool.query(
        `INSERT INTO autonomy_decisions
           (ticket_id, assessment_id, mode, decision, reasons, actor_type,
            actor_id, reviewed_sha, merge_queue_id, merge_commit_sha,
            policy_template, risk_tier, evidence_snapshot)
         SELECT ad.ticket_id, ad.assessment_id, 'auto_merge_low_risk', 'merged',
                '[]'::jsonb, 'agent', ad.actor_id, ad.reviewed_sha, $1, $4,
                ad.policy_template, ad.risk_tier, ad.evidence_snapshot
           FROM autonomy_decisions ad
          WHERE ad.mode = 'auto_merge_low_risk'
            AND ad.decision = 'allow'
            AND (ad.merge_queue_id = $1
                 OR (ad.merge_queue_id IS NULL
                     AND ad.ticket_id = $2
                     AND ad.reviewed_sha = $3))
            AND NOT EXISTS (
              SELECT 1 FROM autonomy_decisions m
               WHERE m.merge_queue_id = $1 AND m.decision = 'merged'
            )
          ORDER BY (ad.merge_queue_id = $1) DESC, ad.created_at DESC
          LIMIT 1`,
        [entry.id, entry.ticket_id, entry.head_sha, entry.merge_commit_sha || null]
      );
      await this.db.pool.query(
        `UPDATE autonomy_decisions
            SET merge_queue_id = COALESCE(merge_queue_id, $1),
                merge_commit_sha = COALESCE(merge_commit_sha, $4)
          WHERE mode = 'auto_merge_low_risk'
            AND (merge_queue_id = $1
                 OR (merge_queue_id IS NULL
                     AND ticket_id = $2
                     AND reviewed_sha = $3))`,
        [entry.id, entry.ticket_id, entry.head_sha, entry.merge_commit_sha || null]
      );
    } catch (error) {
      logger.warn(
        'Could not link autonomy decision for merge queue entry {}: {}',
        entry.id, error.message);
    }
  }

  /**
   * fg-82: return a retryable failure to the queue with exponential backoff.
   * The lease guard keeps a reclaimed/merged row from being overwritten.
   */
  async markRetry(id, code, message, { checks = null, delaySeconds = 60 } = {}) {
    const { rows } = await this.db.pool.query(
      `UPDATE merge_queue
          SET status = 'queued',
              error_code = $2,
              error = $3,
              checks = COALESCE($4::jsonb, checks),
              retryable = TRUE,
              next_attempt_at = NOW() + make_interval(secs => $5),
              updated_at = NOW()
        WHERE id = $1 AND status = 'merging'
        RETURNING *`,
      [
        id,
        code,
        message,
        checks ? JSON.stringify(checks) : null,
        Math.max(0, Math.floor(Number(delaySeconds) || 0)),
      ]
    );
    if (rows[0]) this.recordQueueMetric('retry', rows[0].provider);
    return rows[0] || null;
  }

  async markFailed(id, code, message, { checks = null, retryable = false } = {}) {
    const { rows } = await this.db.pool.query(
      `UPDATE merge_queue
          SET status = 'failed',
              error_code = $2,
              error = $3,
              checks = COALESCE($4::jsonb, checks),
              retryable = $5,
              next_attempt_at = NULL,
              updated_at = NOW()
        WHERE id = $1 AND status = 'merging'
        RETURNING *`,
      [id, code, message, checks ? JSON.stringify(checks) : null, retryable === true]
    );
    if (rows[0]) {
      this.recordQueueMetric('failed', rows[0].provider);
      return rows[0];
    }
    const current = await this.db.pool.query(
      'SELECT * FROM merge_queue WHERE id = $1', [id]);
    return current.rows[0] || null;
  }

  async get(projectId, id) {
    const { rows } = await this.db.pool.query(
      'SELECT * FROM merge_queue WHERE project_id = $1 AND id = $2',
      [projectId, id]
    );
    if (!rows[0]) throw new NotFoundError('Merge queue entry not found');
    return mapRow(rows[0]);
  }

  async list(projectId, { status = null, limit = 20 } = {}) {
    const { rows } = await this.db.pool.query(
      `SELECT * FROM merge_queue
        WHERE project_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY enqueued_at DESC
        LIMIT $3`,
      [projectId, status || null, queueLimit(limit)]
    );
    return rows.map(mapRow);
  }
}

const service = new MergeQueueService();
module.exports = service;
module.exports.MergeQueueService = MergeQueueService;
module.exports.ACTIVE = ACTIVE;
module.exports.mapRow = mapRow;
module.exports.maxAttempts = maxAttempts;
module.exports.retryDelaySeconds = retryDelaySeconds;
