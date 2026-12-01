const { pool } = require('../db');
const MergeService = require('./MergeService');
const logger = require('../utils/logger');
const { ConflictError } = require('../errors/HttpError');

/**
 * fg-36c2: priority merge queue.
 *
 * The synchronous merge gate (fg-36c1) is still the safety boundary. When
 * `MERGE_QUEUE_ENABLED=true`, the route enqueues a preflighted merge instead
 * of merging inline; a single worker claims one due row at a time, so merges
 * are serialized while the human approval and the pinned head are preserved.
 *
 * A failed attempt is retried with a fixed delay up to
 * `MERGE_QUEUE_MAX_ATTEMPTS`; a stale `merging` claim is returned to the queue
 * after `MERGE_QUEUE_STALE_SECONDS`. The queue is a single global worker;
 * `MergeService` still holds the per-project advisory lock.
 */

const DEFAULTS = Object.freeze({
  intervalSeconds: 30,
  retrySeconds: 60,
  maxAttempts: 10,
  staleSeconds: 600,
});

function integerEnv(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function truthyEnv(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return !/^(false|0|no|off)$/i.test(String(value).trim());
}

class MergeQueueService {
  constructor({
    pool: db = pool,
    merge = MergeService,
    config = process.env,
    log = logger,
  } = {}) {
    this.pool = db;
    this.merge = merge;
    this.config = config;
    this.log = log;
  }

  enabled() {
    // An enabled queue with a zero interval would accept merges and never
    // drain them; treat that as disabled so the route merges synchronously.
    return truthyEnv(this.config.MERGE_QUEUE_ENABLED, false)
      && this.intervalMs() > 0;
  }

  intervalMs() {
    return integerEnv(
      this.config.MERGE_QUEUE_INTERVAL_SECONDS,
      DEFAULTS.intervalSeconds,
      0,
      3600
    ) * 1000;
  }

  retrySeconds() {
    return integerEnv(
      this.config.MERGE_QUEUE_RETRY_SECONDS,
      DEFAULTS.retrySeconds,
      1,
      86400
    );
  }

  maxAttempts() {
    return integerEnv(
      this.config.MERGE_QUEUE_MAX_ATTEMPTS,
      DEFAULTS.maxAttempts,
      1,
      100
    );
  }

  staleSeconds() {
    return integerEnv(
      this.config.MERGE_QUEUE_STALE_SECONDS,
      DEFAULTS.staleSeconds,
      60,
      86400
    );
  }

  /**
   * Preflight the ticket/PR/head (not the checks) and add one active queue
   * entry. A second enqueue for the same ticket returns the existing entry.
   */
  async enqueue(projectId, ticketId, {
    method = null,
    expectedHeadSha = null,
    provider = null,
    actorId = null,
    priority = 0,
  } = {}) {
    const methodValue = this.merge.resolveMethod(method);
    const inspection = await this.merge.inspect(projectId, ticketId, {
      provider,
      expectedHeadSha,
    });

    const existing = await this.pool.query(
      `SELECT * FROM merge_queue
        WHERE ticket_id = $1 AND status IN ('queued', 'merging')
        LIMIT 1`,
      [ticketId]
    );
    if (existing.rows[0]) {
      const active = existing.rows[0];
      const samePin = active.head_sha === inspection.headSha
        && Number(active.pr_number) === Number(inspection.review.number);
      if (samePin || active.status === 'merging') {
        return { created: false, entry: active };
      }
      // A newer approval (different head/PR) supersedes a still-queued entry;
      // the old row stays as terminal history.
      await this.pool.query(
        `UPDATE merge_queue
            SET status = 'failed',
                error = 'superseded by a newer approval',
                started_at = NULL
          WHERE id = $1`,
        [active.id]
      );
    }

    const requestedBy = actorId !== null && actorId !== undefined && actorId !== ''
      && Number.isInteger(Number(actorId))
      ? Number(actorId)
      : null;
    const priorityValue = Number.isInteger(Number(priority)) ? Number(priority) : 0;

    const inserted = await this.pool.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, head_sha, base_sha, provider,
          method, priority, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        projectId,
        ticketId,
        inspection.review.number,
        inspection.headSha,
        inspection.review.baseSha || null,
        inspection.review.provider || provider || null,
        methodValue,
        priorityValue,
        requestedBy,
      ]
    );
    if (inserted.rows[0]) {
      return { created: true, entry: inserted.rows[0] };
    }

    // A concurrent enqueue won the partial unique index; return its row.
    const active = await this.pool.query(
      `SELECT * FROM merge_queue
        WHERE ticket_id = $1 AND status IN ('queued', 'merging')
        LIMIT 1`,
      [ticketId]
    );
    if (!active.rows[0]) {
      throw new ConflictError('Could not enqueue the merge');
    }
    return { created: false, entry: active.rows[0] };
  }

  async latest(ticketId) {
    const result = await this.pool.query(
      `SELECT * FROM merge_queue
        WHERE ticket_id = $1
        ORDER BY enqueued_at DESC, id DESC
        LIMIT 1`,
      [ticketId]
    );
    return result.rows[0] || null;
  }

  async reapStale() {
    const result = await this.pool.query(
      `UPDATE merge_queue
          SET status = 'queued',
              started_at = NULL,
              error = 'stale claim reclaimed',
              next_attempt_at = NOW()
        WHERE status = 'merging'
          AND started_at IS NOT NULL
          AND started_at < NOW() - ($1 * INTERVAL '1 second')`,
      [this.staleSeconds()]
    );
    return result.rowCount || 0;
  }

  /**
   * Claim and process one due entry. `FOR UPDATE SKIP LOCKED` makes concurrent
   * workers safe; a single worker is the default deployment.
   */
  async processNext() {
    await this.reapStale();

    const claim = await this.pool.query(
      `UPDATE merge_queue
          SET status = 'merging',
              started_at = NOW(),
              error = NULL
        WHERE id = (
          SELECT id FROM merge_queue
           WHERE status = 'queued'
             AND next_attempt_at <= NOW()
           ORDER BY priority DESC, enqueued_at ASC, id ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED
        )
        RETURNING *`
    );
    const entry = claim.rows[0];
    if (!entry) return { processed: false, entry: null };

    try {
      const result = await this.merge.merge(entry.project_id, entry.ticket_id, {
        method: entry.method,
        expectedHeadSha: entry.head_sha,
        provider: entry.provider || null,
        actorId: entry.requested_by == null ? null : String(entry.requested_by),
        queueEntryId: entry.id,
      });
      await this.pool.query(
        `UPDATE merge_queue
            SET status = 'merged',
                merge_commit_sha = $2,
                merged_at = NOW(),
                error = NULL
          WHERE id = $1`,
        [entry.id, result.mergeCommitSha || null]
      );
      return { processed: true, entry, result };
    } catch (error) {
      const attempts = Number(entry.attempts || 0) + 1;
      const status = attempts >= this.maxAttempts() ? 'failed' : 'queued';
      const message = String(error && error.message ? error.message : error)
        .slice(0, 1000);
      await this.pool.query(
        `UPDATE merge_queue
            SET status = $2,
                attempts = $3,
                error = $4,
                started_at = NULL,
                next_attempt_at = NOW() + ($5 * INTERVAL '1 second')
          WHERE id = $1`,
        [entry.id, status, attempts, message, this.retrySeconds()]
      );
      this.log.warn(
        `Merge queue entry ${entry.id} failed (attempt ${attempts}/${this.maxAttempts()}): ${message}`);
      return { processed: true, entry, error };
    }
  }
}

const instance = new MergeQueueService();
module.exports = instance;
module.exports.MergeQueueService = MergeQueueService;
module.exports.DEFAULTS = DEFAULTS;
