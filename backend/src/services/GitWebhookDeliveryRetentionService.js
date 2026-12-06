const { pool } = require('../db');
const logger = require('../utils/logger');
const metrics = require('./GitWebhookDeliveryMetrics');

const DEFAULT_RETENTION_DAYS = 90;
const BATCH_SIZE = 1000;
const MAX_BATCHES = 20;
const DEFAULT_INTERVAL_SECONDS = 6 * 60 * 60;
const MIN_INTERVAL_SECONDS = 60;
const MAX_INTERVAL_SECONDS = 7 * 24 * 60 * 60;
const RETENTION_INTERVAL_MS = DEFAULT_INTERVAL_SECONDS * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FAILURE_ALERT_THRESHOLD = 3;
const MIN_FAILURE_ALERT_THRESHOLD = 1;
const MAX_FAILURE_ALERT_THRESHOLD = 100;

const DELETE_SQL = `
  DELETE FROM git_webhook_deliveries
   WHERE id IN (
     SELECT id
       FROM git_webhook_deliveries
      WHERE received_at < $1
      ORDER BY received_at, id
      LIMIT $2
   )
`;

const INVENTORY_SQL = `
  SELECT
    COUNT(*) FILTER (WHERE outcome = 'received')::int AS received,
    COUNT(*) FILTER (WHERE outcome = 'applied')::int AS applied,
    COUNT(*) FILTER (WHERE outcome = 'ignored')::int AS ignored,
    COUNT(*) FILTER (WHERE outcome = 'failed')::int AS failed,
    MIN(received_at) AS oldest
  FROM git_webhook_deliveries
`;

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function resolveIntEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(String(raw).trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

/** fg-74 (fg-66 D4): operator-tunable cadence and batch bounds. */
function resolveRetentionIntervalMs() {
  return resolveIntEnv(
    'GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS',
    DEFAULT_INTERVAL_SECONDS,
    MIN_INTERVAL_SECONDS,
    MAX_INTERVAL_SECONDS
  ) * 1000;
}

function resolveBatchSize() {
  return resolveIntEnv(
    'GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE',
    BATCH_SIZE,
    1,
    BATCH_SIZE
  );
}

function resolveMaxBatches() {
  return resolveIntEnv(
    'GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES',
    MAX_BATCHES,
    1,
    MAX_BATCHES
  );
}

/** fg-76 (fg-66 D3): failures in a row before the retention loop alerts. */
function resolveFailureAlertThreshold() {
  return resolveIntEnv(
    'GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD',
    DEFAULT_FAILURE_ALERT_THRESHOLD,
    MIN_FAILURE_ALERT_THRESHOLD,
    MAX_FAILURE_ALERT_THRESHOLD
  );
}

function resolveRetentionDays(value) {
  const raw = value === undefined || value === null || value === ''
    ? process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS
    : value;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_RETENTION_DAYS;
  return Math.floor(parsed);
}

class GitWebhookDeliveryRetentionService {
  constructor({ db = pool, deliveryMetrics = metrics } = {}) {
    this.db = db;
    this.metrics = deliveryMetrics;
  }

  /**
   * Delete deliveries older than the configured window in bounded batches,
   * then refresh the retained inventory. The caller owns logging; a failed
   * pass rejects after incrementing the failure counter.
   */
  async purgeExpired({
    now = new Date(),
    retentionDays,
    batchSize = resolveBatchSize(),
    maxBatches = resolveMaxBatches(),
  } = {}) {
    const days = resolveRetentionDays(retentionDays);
    const batch = clampInt(batchSize, BATCH_SIZE, 1, BATCH_SIZE);
    const cap = clampInt(maxBatches, MAX_BATCHES, 1, MAX_BATCHES);
    const at = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(at.getTime())) {
      throw new TypeError('now must be a valid date');
    }
    const cutoff = days > 0 ? new Date(at.getTime() - days * DAY_MS) : null;

    let deleted = 0;
    let batches = 0;
    let lastCount = 0;

    try {
      if (days > 0) {
        while (batches < cap) {
          const result = await this.db.query(DELETE_SQL, [cutoff, batch]);
          const count = result.rowCount || 0;
          deleted += count;
          batches += 1;
          lastCount = count;
          // Record each committed batch so a later failure still reports the
          // rows that were actually removed.
          this.metrics.recordPurged(count);
          if (count < batch) break;
        }
      }

      const inventory = await this.db.query(INVENTORY_SQL);
      const row = inventory.rows[0] || {};
      this.metrics.recordRows({
        received: row.received,
        applied: row.applied,
        ignored: row.ignored,
        failed: row.failed,
      });
      this.metrics.recordOldest(row.oldest);
      this.metrics.recordSuccess(at);

      return {
        disabled: days === 0,
        retentionDays: days,
        cutoff,
        deleted,
        batches,
        capped: days > 0 && batches === cap && lastCount === batch,
        oldest: row.oldest || null,
      };
    } catch (error) {
      this.metrics.recordFailure();
      throw error;
    }
  }

  /**
   * fg-110 (fg-76 D2): read-only health view for platform admins. Reuses the
   * same inventory query as a purge pass and the in-process gauges for the
   * runtime state, so an operator sees what the alerting rules see.
   */
  async health({ now = new Date() } = {}) {
    const at = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(at.getTime())) {
      throw new TypeError('now must be a valid date');
    }

    const retentionDays = resolveRetentionDays();
    const intervalSeconds = resolveRetentionIntervalMs() / 1000;
    let runtime = { lastSuccessAt: null, consecutiveFailures: 0, activeAlerts: [] };
    if (typeof this.metrics.snapshot === 'function') {
      try {
        runtime = await this.metrics.snapshot();
      } catch (error) {
        // The inventory view is still useful if the gauge snapshot fails.
        logger.warn(
          'Git webhook delivery retention health snapshot failed:',
          error?.message || String(error)
        );
      }
    }

    let inventory = null;
    let inventoryAvailable = true;
    try {
      const result = await this.db.query(INVENTORY_SQL);
      const row = (result.rows && result.rows[0]) || {};
      const rows = {
        received: Number(row.received) || 0,
        applied: Number(row.applied) || 0,
        ignored: Number(row.ignored) || 0,
        failed: Number(row.failed) || 0,
      };
      inventory = {
        rows,
        total: rows.received + rows.applied + rows.ignored + rows.failed,
        oldestReceivedAt: row.oldest || null,
      };
    } catch (error) {
      inventoryAvailable = false;
      logger.warn(
        'Git webhook delivery retention health inventory failed:',
        error?.message || String(error)
      );
    }

    const activeAlerts = Array.isArray(runtime.activeAlerts) ? runtime.activeAlerts : [];
    let status = 'healthy';
    if (retentionDays === 0) status = 'disabled';
    else if (!inventoryAvailable) status = 'degraded';
    else if (activeAlerts.length > 0) status = 'alerting';
    else if (!runtime.lastSuccessAt) status = 'unknown';

    return {
      status,
      retention: {
        days: retentionDays,
        intervalSeconds,
        batchSize: resolveBatchSize(),
        maxBatches: resolveMaxBatches(),
        failureAlertThreshold: resolveFailureAlertThreshold(),
        staleAfterSeconds: intervalSeconds * 2,
      },
      inventory,
      inventoryAvailable,
      runtime: {
        lastSuccessAt: runtime.lastSuccessAt || null,
        consecutiveFailures: Number(runtime.consecutiveFailures) || 0,
        activeAlerts,
      },
      checkedAt: at,
    };
  }
}

const instance = new GitWebhookDeliveryRetentionService();

/**
 * Start the retention loop. Runs once immediately, then on the interval.
 * Returns a stop function so tests can clear the timer.
 *
 * fg-76 (fg-66 D3): the loop tracks the failure streak and the age of the last
 * success. A streak at the threshold, or no success for two intervals, raises
 * one alert per reason (guarded by the active-reason set so a persistent
 * failure is not logged every tick); a later success logs one recovery. The
 * same state is published as gauges for external alerting.
 */
function start({
  intervalMs = resolveRetentionIntervalMs(),
  service = instance,
  log = logger,
  failureAlertThreshold = resolveFailureAlertThreshold(),
} = {}) {
  const interval = Math.max(1, Number(intervalMs) || RETENTION_INTERVAL_MS);
  const threshold = clampInt(
    failureAlertThreshold,
    DEFAULT_FAILURE_ALERT_THRESHOLD,
    MIN_FAILURE_ALERT_THRESHOLD,
    MAX_FAILURE_ALERT_THRESHOLD
  );
  // fg-75 (fg-74 D1): show the cadence actually in effect, after the clamps.
  // fg-99 (fg-79 D1): include the effective alert threshold alongside it.
  // fg-103 (fg-75 D1): publish the same values as structured log metadata.
  const cadence = {
    intervalSeconds: interval / 1000,
    batch: resolveBatchSize(),
    maxBatches: resolveMaxBatches(),
    retentionDays: resolveRetentionDays(),
    threshold,
  };
  log.info(
    'Git webhook delivery retention scheduled: '
    + `interval=${cadence.intervalSeconds}s `
    + `batch=${cadence.batch} `
    + `maxBatches=${cadence.maxBatches} `
    + `retentionDays=${cadence.retentionDays} `
    + `threshold=${cadence.threshold}`,
    cadence
  );
  const staleAfterMs = interval * 2;
  const deliveryMetrics = service.metrics;

  let consecutiveFailures = 0;
  let lastSuccessAt = null;
  let activeReasons = new Set();

  const publishHealth = () => {
    if (deliveryMetrics && typeof deliveryMetrics.recordHealth === 'function') {
      deliveryMetrics.recordHealth({
        consecutiveFailures,
        reasons: [...activeReasons],
      });
    }
  };

  const detail = (reason, at) => {
    if (reason === 'failures') {
      return `${consecutiveFailures} consecutive pass(es) failed`;
    }
    const age = lastSuccessAt
      ? Math.max(0, Math.round((at.getTime() - lastSuccessAt.getTime()) / 1000))
      : 0;
    return `no successful pass in ${age}s (threshold `
      + `${Math.round(staleAfterMs / 1000)}s)`;
  };

  const onSuccess = () => {
    const recovered = [...activeReasons];
    consecutiveFailures = 0;
    lastSuccessAt = new Date();
    activeReasons = new Set();
    publishHealth();
    if (recovered.length > 0 && typeof log.info === 'function') {
      log.info(`Git webhook delivery retention recovered (${recovered.join(', ')})`);
    }
  };

  const onFailure = (error) => {
    const at = new Date();
    consecutiveFailures += 1;
    const reasons = new Set();
    if (consecutiveFailures >= threshold) reasons.add('failures');
    if (lastSuccessAt && at.getTime() - lastSuccessAt.getTime() >= staleAfterMs) {
      reasons.add('stale');
    }
    const newly = [...reasons].filter((reason) => !activeReasons.has(reason));
    activeReasons = reasons;
    publishHealth();
    log.error('Git webhook delivery retention failed:', error.message);
    for (const reason of newly) {
      log.error(
        `Git webhook delivery retention alert (${reason}): ${detail(reason, at)}`
      );
    }
  };

  const tick = () => {
    let pass;
    try {
      pass = service.purgeExpired();
    } catch (error) {
      onFailure(error);
      return;
    }
    Promise.resolve(pass).then(onSuccess, onFailure);
  };
  tick();
  const timer = setInterval(tick, interval);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}

module.exports = instance;
module.exports.GitWebhookDeliveryRetentionService = GitWebhookDeliveryRetentionService;
module.exports.start = start;
module.exports.DEFAULT_RETENTION_DAYS = DEFAULT_RETENTION_DAYS;
module.exports.BATCH_SIZE = BATCH_SIZE;
module.exports.MAX_BATCHES = MAX_BATCHES;
module.exports.RETENTION_INTERVAL_MS = RETENTION_INTERVAL_MS;
module.exports.resolveRetentionIntervalMs = resolveRetentionIntervalMs;
module.exports.resolveBatchSize = resolveBatchSize;
module.exports.resolveMaxBatches = resolveMaxBatches;
module.exports.resolveFailureAlertThreshold = resolveFailureAlertThreshold;
module.exports.DEFAULT_FAILURE_ALERT_THRESHOLD = DEFAULT_FAILURE_ALERT_THRESHOLD;
