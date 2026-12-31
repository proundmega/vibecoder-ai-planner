const { pool } = require('../db');
const logger = require('../utils/logger');
const { redactResult } = require('../utils/repoProfileRedaction');
const { ValidationError } = require('../errors/HttpError');

/**
 * fg-169 (fg-39 D18): audit-grade repo profile lifecycle events.
 *
 * Every lifecycle mutation writes its event through the same transaction
 * client as the profile change, so a committed profile mutation always has its
 * event and a rollback never leaves an orphan event. Events carry no
 * cascading foreign keys; the append-only trigger only allows deletes inside
 * the retention purge transaction.
 */

const ALLOWED_ACTIONS = Object.freeze(new Set([
  'created', 'updated', 'activated', 'reactivated', 'retired',
]));
const ALLOWED_STATUSES = Object.freeze(new Set(['draft', 'active', 'inactive']));
const MAX_METADATA_BYTES = 16 * 1024;
const MAX_METADATA_DEPTH = 4;
const MAX_METADATA_KEYS = 64;
const MAX_ARRAY_ITEMS = 64;
const MAX_STRING_LENGTH = 500;
const MAX_VERSION = 1000000;

const DEFAULT_RETENTION_DAYS = 365;
const MIN_RETENTION_DAYS = 0;
const MAX_RETENTION_DAYS = 3650;
const DEFAULT_INTERVAL_SECONDS = 6 * 60 * 60;
const MIN_INTERVAL_SECONDS = 60;
const MAX_INTERVAL_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_BATCH_SIZE = 1000;
const MIN_BATCH_SIZE = 1;
const MAX_BATCH_SIZE = 1000;
const DEFAULT_MAX_BATCHES = 20;
const MIN_MAX_BATCHES = 1;
const MAX_MAX_BATCHES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

function intEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(String(raw).trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function resolveRetentionDays() {
  const raw = process.env.REPO_PROFILE_EVENT_RETENTION_DAYS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_RETENTION_DAYS;
  }
  const parsed = Number(String(raw).trim());
  if (!Number.isInteger(parsed) || parsed < MIN_RETENTION_DAYS || parsed > MAX_RETENTION_DAYS) {
    return DEFAULT_RETENTION_DAYS;
  }
  return parsed;
}

function resolveRetentionIntervalMs() {
  return intEnv(
    'REPO_PROFILE_EVENT_RETENTION_INTERVAL_SECONDS',
    DEFAULT_INTERVAL_SECONDS,
    MIN_INTERVAL_SECONDS,
    MAX_INTERVAL_SECONDS
  ) * 1000;
}

function resolveBatchSize() {
  return intEnv(
    'REPO_PROFILE_EVENT_RETENTION_BATCH_SIZE',
    DEFAULT_BATCH_SIZE,
    MIN_BATCH_SIZE,
    MAX_BATCH_SIZE
  );
}

function resolveMaxBatches() {
  return intEnv(
    'REPO_PROFILE_EVENT_RETENTION_MAX_BATCHES',
    DEFAULT_MAX_BATCHES,
    MIN_MAX_BATCHES,
    MAX_MAX_BATCHES
  );
}

function boundValue(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, MAX_STRING_LENGTH);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= MAX_METADATA_DEPTH) return null;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => boundValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const output = {};
    for (const key of Object.keys(value).sort().slice(0, MAX_METADATA_KEYS)) {
      output[String(key).slice(0, 128)] = boundValue(value[key], depth + 1);
    }
    return output;
  }
  return null;
}

/** Bound, redact and size-check event metadata before it reaches the DB. */
function normalizeMetadata(metadata) {
  if (metadata === undefined || metadata === null) return {};
  if (typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new ValidationError('repo profile event metadata must be an object');
  }
  const bounded = boundValue(metadata, 0);
  const redacted = redactResult(bounded);
  if (typeof redacted !== 'object' || redacted === null || Array.isArray(redacted)) {
    throw new ValidationError('repo profile event metadata must be an object');
  }
  if (Buffer.byteLength(JSON.stringify(redacted), 'utf8') > MAX_METADATA_BYTES) {
    throw new ValidationError('repo profile event metadata exceeds 16 KiB');
  }
  return redacted;
}

function normalizeStatus(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const status = String(value);
  if (!ALLOWED_STATUSES.has(status)) {
    throw new ValidationError(`${field} is not a valid repo profile status`);
  }
  return status;
}

function normalizeEvent(event = {}) {
  const projectId = Number(event.projectId);
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new ValidationError('projectId must be a positive integer');
  }
  const profileId = event.profileId === undefined || event.profileId === null
    || event.profileId === ''
    ? null
    : String(event.profileId);
  if (profileId !== null && profileId.length > 64) {
    throw new ValidationError('profileId is too long');
  }
  const version = event.version === undefined || event.version === null
    || event.version === ''
    ? null
    : Number(event.version);
  if (version !== null && (
    !Number.isInteger(version) || version <= 0 || version > MAX_VERSION
  )) {
    throw new ValidationError('version must be a positive integer up to 1000000');
  }
  const actorId = event.actorId === undefined || event.actorId === null
    || event.actorId === ''
    ? null
    : Number(event.actorId);
  if (actorId !== null && (!Number.isInteger(actorId) || actorId <= 0)) {
    throw new ValidationError('actorId must be a positive integer or null');
  }
  const action = String(event.action || '');
  if (!ALLOWED_ACTIONS.has(action)) {
    throw new ValidationError('action is not a valid repo profile event action');
  }
  return {
    projectId,
    profileId,
    version,
    actorId,
    action,
    fromStatus: normalizeStatus(event.fromStatus, 'fromStatus'),
    toStatus: normalizeStatus(event.toStatus, 'toStatus'),
    metadata: normalizeMetadata(event.metadata),
  };
}

class RepoProfileEventService {
  /**
   * Append one event using the caller's transaction client. Never swallows a
   * failure: the enclosing profile mutation rolls back with it.
   */
  async record(client, rawEvent) {
    if (!client || typeof client.query !== 'function') {
      throw new ValidationError('a transaction client is required for repo profile events');
    }
    const event = normalizeEvent(rawEvent);
    await client.query(
      `INSERT INTO repo_profile_events
         (project_id, profile_id, version, actor_id, action, from_status, to_status, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        event.projectId,
        event.profileId,
        event.version,
        event.actorId,
        event.action,
        event.fromStatus,
        event.toStatus,
        JSON.stringify(event.metadata),
      ]
    );
  }

  /**
   * Delete events older than the configured retention window in bounded
   * batches. Runs in one transaction so a mid-pass failure rolls back cleanly
   * and opts into the append-only trigger guard only for that transaction.
   * retentionDays=0 disables deletion (explicit operator opt-out).
   */
  async purgeExpired({
    now = new Date(),
    retentionDays,
    batchSize,
    maxBatches,
  } = {}) {
    const days = retentionDays === undefined
      ? resolveRetentionDays()
      : retentionDays;
    const parsedDays = Number(days);
    if (
      !Number.isInteger(parsedDays)
      || parsedDays < MIN_RETENTION_DAYS
      || parsedDays > MAX_RETENTION_DAYS
    ) {
      throw new ValidationError(
        `retentionDays must be an integer between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS}`
      );
    }
    const batch = batchSize === undefined
      ? resolveBatchSize()
      : Number(batchSize);
    if (!Number.isInteger(batch) || batch < MIN_BATCH_SIZE || batch > MAX_BATCH_SIZE) {
      throw new ValidationError(
        `batchSize must be an integer between ${MIN_BATCH_SIZE} and ${MAX_BATCH_SIZE}`
      );
    }
    const cap = maxBatches === undefined
      ? resolveMaxBatches()
      : Number(maxBatches);
    if (!Number.isInteger(cap) || cap < MIN_MAX_BATCHES || cap > MAX_MAX_BATCHES) {
      throw new ValidationError(
        `maxBatches must be an integer between ${MIN_MAX_BATCHES} and ${MAX_MAX_BATCHES}`
      );
    }
    const at = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(at.getTime())) {
      throw new TypeError('now must be a valid date');
    }
    if (parsedDays === 0) {
      return {
        disabled: true,
        retentionDays: 0,
        cutoff: null,
        deleted: 0,
        batches: 0,
        capped: false,
      };
    }

    const cutoff = new Date(at.getTime() - parsedDays * DAY_MS);
    const client = await pool.connect();
    let deleted = 0;
    let batches = 0;
    let lastCount = 0;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL repo_profile.allow_event_purge = 'on'");
      while (batches < cap) {
        const result = await client.query(
          `DELETE FROM repo_profile_events
           WHERE id IN (
             SELECT id FROM repo_profile_events
             WHERE created_at < $1
             ORDER BY created_at ASC, id ASC
             LIMIT $2
           )`,
          [cutoff, batch]
        );
        const count = result?.rowCount || 0;
        deleted += count;
        batches += 1;
        lastCount = count;
        if (count < batch) break;
      }
      await client.query('COMMIT');
      const summary = {
        disabled: false,
        retentionDays: parsedDays,
        cutoff,
        deleted,
        batches,
        capped: batches === cap && lastCount === batch,
      };
      logger.info(
        `Repo profile event retention purged deleted=${deleted} batches=${batches} `
        + `retentionDays=${parsedDays} capped=${summary.capped}`,
        summary
      );
      return summary;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      logger.error(
        `Repo profile event retention failed after ${batches} batch(es): ${error.message}`
      );
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Start the bounded retention loop. Runs once at startup, then on the
   * configured interval. Returns a stop function for graceful shutdown/tests.
   */
  start({
    intervalMs = resolveRetentionIntervalMs(),
    service = this,
    log = logger,
  } = {}) {
    const interval = Math.max(1000, Number(intervalMs) || DEFAULT_INTERVAL_SECONDS * 1000);
    const cadence = {
      intervalSeconds: interval / 1000,
      batch: resolveBatchSize(),
      maxBatches: resolveMaxBatches(),
      retentionDays: resolveRetentionDays(),
    };
    log.info(
      'Repo profile event retention scheduled: '
      + `interval=${cadence.intervalSeconds}s `
      + `batch=${cadence.batch} `
      + `maxBatches=${cadence.maxBatches} `
      + `retentionDays=${cadence.retentionDays}`,
      cadence
    );
    const tick = () => {
      let pass;
      try {
        pass = service.purgeExpired();
      } catch (error) {
        log.error('Repo profile event retention failed:', error.message);
        return;
      }
      Promise.resolve(pass).catch((error) => {
        log.error('Repo profile event retention failed:', error.message);
      });
    };
    tick();
    const timer = setInterval(tick, interval);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }
}

const instance = new RepoProfileEventService();
module.exports = instance;
module.exports.RepoProfileEventService = RepoProfileEventService;
module.exports.normalizeMetadata = normalizeMetadata;
module.exports.normalizeEvent = normalizeEvent;
module.exports.resolveRetentionDays = resolveRetentionDays;
module.exports.resolveRetentionIntervalMs = resolveRetentionIntervalMs;
module.exports.resolveBatchSize = resolveBatchSize;
module.exports.resolveMaxBatches = resolveMaxBatches;
module.exports.DEFAULT_RETENTION_DAYS = DEFAULT_RETENTION_DAYS;
module.exports.DEFAULT_INTERVAL_SECONDS = DEFAULT_INTERVAL_SECONDS;
module.exports.MAX_METADATA_BYTES = MAX_METADATA_BYTES;
