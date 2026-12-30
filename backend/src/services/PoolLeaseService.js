const crypto = require('crypto');
const { phaseForStatusSql } = require('../constants/ticketPhases');
const { pool } = require('../db');
const HarnessBudgetService = require('./HarnessBudgetService');
const HarnessPrivacyService = require('./HarnessPrivacyService');
const { redactPayload, redactText } = require('../utils/harnessRedaction');
const logger = require('../utils/logger');
const {
  ValidationError,
  NotFoundError,
  ConflictError,
} = require('../errors/HttpError');

/**
 * fg-155: ephemeral pool lease tokens and lifecycle helpers.
 *
 * Lease tokens are short-lived, lease/project/ticket-bound credentials. Only a
 * SHA-256 hash is persisted; the raw token is returned once to the driver and
 * injected into the fresh worker container. Terminal/cleanup transitions clear
 * the hash, which revokes the credential immediately.
 */

const TOKEN_PREFIX = 'pl_';
const TOKEN_PATTERN = /^pl_[A-Za-z0-9_-]{20,200}$/;
const ACTIVE_STATES = Object.freeze(['queued', 'spawning', 'running']);
const TERMINAL_STATES = Object.freeze(['succeeded', 'failed', 'cancelled', 'expired']);
const MAX_METADATA_KEYS = 40;
const MAX_METADATA_STRING = 512;

function isLeaseToken(raw) {
  return typeof raw === 'string' && raw.startsWith(TOKEN_PREFIX);
}

function generateToken() {
  return `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function hashesMatch(raw, storedHash) {
  if (typeof storedHash !== 'string' || storedHash.length !== 64) return false;
  const computed = Buffer.from(hashToken(raw), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  if (computed.length !== stored.length) return false;
  return crypto.timingSafeEqual(computed, stored);
}

function boundedValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    const redacted = redactText(value).replace(/\bpl_[A-Za-z0-9_-]{20,200}\b/g, '[REDACTED]');
    return redacted.length > MAX_METADATA_STRING
      ? `${redacted.slice(0, MAX_METADATA_STRING)}…`
      : redacted;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 4) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => boundedValue(item, depth + 1));
  if (typeof value === 'object' && !(value instanceof Date)) {
    const entries = Object.entries(value).slice(0, MAX_METADATA_KEYS);
    return Object.fromEntries(entries.map(([key, child]) => [key, boundedValue(child, depth + 1)]));
  }
  return '[UNSUPPORTED]';
}

function sanitizeMetadata(metadata) {
  const payload = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? metadata
    : {};
  return redactPayload(boundedValue(payload)).payload;
}

function parseMetadataObject(value) {
  if (!value) return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeLease(row) {
  if (!row) return null;
  return {
    ...row,
    project_id: Number(row.project_id),
    ticket_id: Number(row.ticket_id),
    runtime_id: row.runtime_id != null ? Number(row.runtime_id) : null,
    model_id: row.model_id != null ? Number(row.model_id) : null,
    work_task_id: row.work_task_id || null,
    workTaskId: row.work_task_id || null,
    cleanup_attempts: Number(row.cleanup_attempts || 0),
    metadata: parseMetadataObject(row.metadata),
  };
}

class PoolLeaseService {
  async recordEvent(db, {
    leaseId = null,
    projectId = null,
    ticketId = null,
    eventType,
    metadata = {},
  } = {}) {
    if (!eventType) return null;
    const safe = sanitizeMetadata(metadata);
    try {
      const result = await db.query(
        `INSERT INTO pool_lease_events
           (lease_id, project_id, ticket_id, event_type, metadata)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         RETURNING id`,
        [leaseId, projectId, ticketId, String(eventType).slice(0, 50), JSON.stringify(safe)]
      );
      return result.rows?.[0] || null;
    } catch (error) {
      // Audit failures must not change worker lifecycle decisions; the
      // lifecycle row still carries the state/error code.
      logger.warn(`Pool lease event write failed: ${error.message}`);
      return null;
    }
  }

  /**
   * Mint a short-lived token for a queued/spawning lease. The raw value is
   * returned only to the caller and is never logged or persisted.
   */
  async mintToken({ leaseId, ttlSeconds = 3600, client = pool } = {}) {
    if (!leaseId) throw new ValidationError('leaseId is required');
    const ttl = Number(ttlSeconds);
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 86_400) {
      throw new ValidationError('ttlSeconds must be an integer between 1 and 86400');
    }
    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const result = await client.query(
      `UPDATE pool_leases
          SET token_hash = $2,
              token_expires_at = NOW() + ($3::int * INTERVAL '1 second')
        WHERE id = $1
          AND state IN ('queued', 'spawning')
      RETURNING *, token_expires_at AS token_expires_at_returned`,
      [leaseId, tokenHash, ttl]
    );
    const row = result.rows?.[0];
    if (!row) {
      throw new ConflictError('Pool lease is not in a spawnable state');
    }
    return {
      token: rawToken,
      tokenHash,
      expiresAt: row.token_expires_at || null,
      lease: normalizeLease(row),
    };
  }

  async quarantineDeniedLease(client, lease, code, reason) {
    try {
      await client.query(
        `UPDATE pool_leases
            SET state = 'cleanup',
                token_hash = NULL,
                token_expires_at = NULL,
                error_code = COALESCE(error_code, $2),
                metadata = metadata || jsonb_build_object('terminal_state', 'cancelled')
          WHERE id = $1
            AND state IN ('queued', 'spawning', 'running')`,
        [lease.id, code]
      );
      await this.recordEvent(client, {
        leaseId: lease.id,
        projectId: lease.project_id,
        ticketId: lease.ticket_id,
        eventType: 'lease.auth_denied',
        metadata: { reason },
      });
      await this.recordEvent(client, {
        leaseId: lease.id,
        projectId: lease.project_id,
        ticketId: lease.ticket_id,
        eventType: 'lease.cancelled',
        metadata: { reason, error_code: code },
      });
    } catch (error) {
      logger.warn(`Pool lease quarantine failed: ${error.message}`);
    }
  }

  /**
   * Authenticate a lease token for the worker API and lease endpoints.
   * Returns a discriminated result; callers fail closed on any error.
   */
  async authenticateToken(rawToken, { client = pool } = {}) {
    if (!isLeaseToken(rawToken) || !TOKEN_PATTERN.test(rawToken)) {
      return { status: 'invalid', code: 'LEASE_TOKEN_INVALID' };
    }
    const tokenHash = hashToken(rawToken);
    let result;
    try {
      result = await client.query(
        `SELECT l.*,
                t.project_id AS ticket_project_id,
                t.deleted_at AS ticket_deleted_at,
                r.id AS runtime_id,
                r.node_id AS runtime_node_id,
                r.name AS runtime_name,
                r.role AS runtime_role,
                r.status AS runtime_status,
                r.current_project_id AS runtime_project_id,
                r.model_id AS runtime_model_id,
                n.id AS node_record_id,
                n.owner_id AS node_owner_id,
                n.name AS node_name,
                n.status AS node_status
           FROM pool_leases l
           JOIN tickets t ON t.id = l.ticket_id
           LEFT JOIN agent_runtimes r ON r.id = l.runtime_id
           LEFT JOIN agent_nodes n ON n.id = r.node_id
          WHERE l.token_hash = $1
          LIMIT 1`,
        [tokenHash]
      );
    } catch (error) {
      logger.warn(`Pool lease token lookup failed: ${error.message}`);
      return { status: 'invalid', code: 'LEASE_TOKEN_INVALID' };
    }
    const row = result.rows?.[0];
    if (!row || !hashesMatch(rawToken, row.token_hash)) {
      return { status: 'invalid', code: 'LEASE_TOKEN_INVALID' };
    }

    const now = Date.now();
    if (row.state === 'cleanup' || TERMINAL_STATES.includes(row.state)) {
      await this.recordEvent(client, {
        leaseId: row.id,
        projectId: row.project_id,
        ticketId: row.ticket_id,
        eventType: 'lease.auth_denied',
        metadata: { reason: 'revoked', state: row.state },
      });
      return { status: 'revoked', code: 'LEASE_TOKEN_REVOKED', lease: normalizeLease(row) };
    }
    if (!ACTIVE_STATES.includes(row.state)
        || !['spawning', 'running'].includes(row.state)
        || !row.token_hash) {
      return { status: 'revoked', code: 'LEASE_TOKEN_REVOKED', lease: normalizeLease(row) };
    }
    if (!row.token_expires_at || new Date(row.token_expires_at).getTime() <= now) {
      return { status: 'expired', code: 'LEASE_TOKEN_EXPIRED', lease: normalizeLease(row) };
    }
    if (!row.lease_expires_at || new Date(row.lease_expires_at).getTime() <= now) {
      return { status: 'expired', code: 'LEASE_EXPIRED', lease: normalizeLease(row) };
    }
    if (row.ticket_deleted_at
        || String(row.ticket_project_id) !== String(row.project_id)) {
      return { status: 'revoked', code: 'LEASE_TICKET_INVALID', lease: normalizeLease(row) };
    }
    if (!row.runtime_id
        || ['stopped', 'draining', 'pending'].includes(row.runtime_status)
        || String(row.runtime_project_id) !== String(row.project_id)) {
      return { status: 'revoked', code: 'LEASE_RUNTIME_INVALID', lease: normalizeLease(row) };
    }
    if (!row.node_record_id || row.node_status === 'revoked') {
      return { status: 'revoked', code: 'LEASE_NODE_INVALID', lease: normalizeLease(row) };
    }

    let policy = null;
    try {
      policy = await HarnessBudgetService.getLeaseAdmission(row.project_id, { client });
    } catch (error) {
      logger.warn(`Pool lease budget check failed: ${error.message}`);
      return { status: 'revoked', code: 'LEASE_POLICY_UNAVAILABLE' };
    }
    const normalizedLease = normalizeLease(row);
    if (policy && policy.killSwitch) {
      await this.quarantineDeniedLease(client, normalizedLease, 'KILL_SWITCH', 'kill_switch');
      return {
        status: 'killed',
        code: 'KILL_SWITCH_ACTIVE',
        lease: normalizedLease,
      };
    }
    const dailyLimit = Number(policy?.quotas?.dailyCostUsd || 0);
    if (dailyLimit > 0 && Number(policy?.dailySpendUsd || 0) >= dailyLimit) {
      await this.quarantineDeniedLease(
        client, normalizedLease, 'BUDGET_EXHAUSTED', 'budget_exhausted');
      return {
        status: 'killed',
        code: 'BUDGET_EXHAUSTED',
        lease: normalizedLease,
      };
    }
    const leaseMetadata = row.metadata && typeof row.metadata === 'object'
      ? row.metadata
      : (() => {
        try { return JSON.parse(row.metadata || '{}'); } catch { return {}; }
      })();
    try {
      await HarnessPrivacyService.assertProviderAllowed({
        projectId: row.project_id,
        provider: row.provider,
        providerBaseUrl: leaseMetadata.provider_base_url || null,
        providerRegion: process.env.AI_REGION || null,
        client,
      });
    } catch {
      await this.quarantineDeniedLease(
        client, normalizedLease, 'PRIVACY_DENIED', 'privacy_denied');
      return {
        status: 'killed',
        code: 'PRIVACY_DENIED',
        lease: normalizedLease,
      };
    }

    const lease = normalizedLease;
    lease.projectId = lease.project_id;
    lease.ticketId = lease.ticket_id;
    lease.workTaskId = lease.work_task_id || null;
    const runtime = {
      id: Number(row.runtime_id),
      node_id: Number(row.runtime_node_id),
      name: row.runtime_name,
      role: row.runtime_role || lease.role,
      status: row.runtime_status,
      current_project_id: row.runtime_project_id != null
        ? Number(row.runtime_project_id)
        : lease.project_id,
      model_id: row.runtime_model_id != null ? Number(row.runtime_model_id) : null,
      lease_id: lease.id,
    };
    const node = {
      id: Number(row.node_record_id),
      owner_id: Number(row.node_owner_id),
      name: row.node_name,
      status: row.node_status,
    };
    return {
      status: 'ok',
      lease,
      runtime,
      node,
      projectOwnerId: node.owner_id,
    };
  }

  async heartbeat({
    leaseId,
    ttlSeconds = 1800,
    maxLifetimeSeconds = 6 * 60 * 60,
    client = pool,
  } = {}) {
    if (!leaseId) throw new ValidationError('leaseId is required');
    const ttl = Number(ttlSeconds);
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 86_400) {
      throw new ValidationError('ttlSeconds must be an integer between 1 and 86400');
    }
    const maxLifetime = Number(maxLifetimeSeconds);
    if (!Number.isInteger(maxLifetime) || maxLifetime < 1 || maxLifetime > 7 * 24 * 60 * 60) {
      throw new ValidationError('maxLifetimeSeconds must be an integer between 1 and 604800');
    }
    const result = await client.query(
      `UPDATE pool_leases
          SET heartbeat_at = NOW(),
              lease_expires_at = LEAST(
                GREATEST(
                  COALESCE(lease_expires_at, NOW()),
                  NOW() + ($2::int * INTERVAL '1 second')
                ),
                created_at + ($3::int * INTERVAL '1 second')
              )
        WHERE id = $1
          AND state IN ('spawning', 'running')
          AND token_hash IS NOT NULL
      RETURNING id, state, lease_expires_at, token_expires_at, heartbeat_at`,
      [leaseId, ttl, maxLifetime]
    );
    return result.rows?.[0] || null;
  }

  /**
   * Retention purge for the append-only pool event stream. The transaction
   * opts in to the delete guard; updates are never allowed.
   */
  async purgeExpiredEvents({ retentionDays = 30 } = {}) {
    const days = Number(retentionDays);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      throw new ValidationError('retentionDays must be an integer between 1 and 3650');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL pool.allow_event_purge = 'on'");
      const result = await client.query(
        `DELETE FROM pool_lease_events
          WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')`,
        [days]
      );
      await client.query('COMMIT');
      return { purged: result.rowCount || 0 };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Worker-reported terminal result. Moves the lease to cleanup and revokes
   * the token; the driver/reaper performs resource destruction and marks the
   * lease terminal.
   */
  async reportResult({
    leaseId,
    state = 'succeeded',
    errorCode = null,
    client = pool,
  } = {}) {
    if (!leaseId) throw new ValidationError('leaseId is required');
    if (!['succeeded', 'failed'].includes(state)) {
      throw new ValidationError("state must be 'succeeded' or 'failed'");
    }
    const normalizedError = errorCode == null || errorCode === ''
      ? null
      : String(errorCode).slice(0, 64);
    const result = await client.query(
      `UPDATE pool_leases
          SET state = 'cleanup',
              token_hash = NULL,
              token_expires_at = NULL,
              error_code = COALESCE($3, error_code),
              metadata = metadata || jsonb_build_object('terminal_state', $2::text)
        WHERE id = $1
          AND state IN ('spawning', 'running')
      RETURNING *`,
      [leaseId, state, normalizedError]
    );
    const row = result.rows?.[0];
    if (!row) {
      throw new ConflictError('Pool lease is not active');
    }
    await this.recordEvent(client, {
      leaseId: row.id,
      projectId: row.project_id,
      ticketId: row.ticket_id,
      eventType: 'lease.result_reported',
      metadata: { result_state: state, error_code: normalizedError },
    });
    return normalizeLease(row);
  }

  async getLease(leaseId, { client = pool } = {}) {
    if (!leaseId) throw new ValidationError('leaseId is required');
    const result = await client.query(
      `SELECT l.*,
              r.node_id AS runtime_node_id,
              r.status AS runtime_status,
              r.current_project_id AS runtime_project_id
         FROM pool_leases l
         LEFT JOIN agent_runtimes r ON r.id = l.runtime_id
        WHERE l.id = $1`,
      [leaseId]
    );
    if (!result.rows?.[0]) throw new NotFoundError('Pool lease not found');
    return normalizeLease(result.rows[0]);
  }

  /**
   * Release runtime/run reservations and revoke grants for a lease. Used when
   * a lease enters cleanup or is cancelled/failed by the reaper.
   */
  async releaseRuntimeResources(client, lease, reason) {
    if (!lease || !lease.runtime_id) return;
    const safeReason = String(reason || 'pool lease ended').slice(0, 200);
    if (lease.work_task_id) {
      // Task lease: only task runs are reconciled here; ticket assignment and
      // ticket-level harness_leases/harness_runs stay untouched.
      await client.query(
        `UPDATE harness_runs
            SET status = 'failed',
                budget_reserved_usd = 0,
                finished_at = COALESCE(finished_at, NOW()),
                error = COALESCE(error, $2)
          WHERE runtime_id = $1
            AND status = 'running'
            AND purpose = 'task'
            AND work_task_id = $3`,
        [lease.runtime_id, safeReason, lease.work_task_id]
      );
      await client.query(
        `DELETE FROM harness_task_leases
          WHERE work_task_id = $1
             OR run_id IN (
               SELECT id FROM harness_runs
                WHERE runtime_id = $2 AND purpose = 'task'
             )`,
        [lease.work_task_id, lease.runtime_id]
      );
      await client.query(
        `UPDATE work_tasks
            SET status = CASE
                  WHEN status IN ('claiming', 'running') THEN 'failed'
                  ELSE status
                END,
                error_code = COALESCE(error_code, 'LEASE_ENDED'),
                claim_lease_id = NULL,
                claimed_runtime_id = NULL,
                finished_at = CASE
                  WHEN status IN ('claiming', 'running') THEN NOW()
                  ELSE finished_at
                END,
                updated_at = NOW()
          WHERE id = $1
            AND status IN ('claiming', 'running')`,
        [lease.work_task_id]
      );
    } else {
      await client.query(
        `UPDATE harness_runs
            SET status = CASE
                  WHEN NULLIF(BTRIM(pr_url), '') IS NOT NULL THEN 'succeeded'
                  WHEN NULLIF(BTRIM(head_sha), '') IS NOT NULL THEN 'succeeded'
                  ELSE 'failed'
                END,
                budget_reserved_usd = 0,
                finished_at = COALESCE(finished_at, NOW()),
                error = CASE
                  WHEN NULLIF(BTRIM(pr_url), '') IS NOT NULL THEN error
                  WHEN NULLIF(BTRIM(head_sha), '') IS NOT NULL THEN error
                  ELSE COALESCE(error, $2)
                END
          WHERE runtime_id = $1 AND status = 'running' AND purpose <> 'task'`,
        [lease.runtime_id, safeReason]
      );
    }
    await client.query(
      `DELETE FROM harness_leases WHERE runtime_id = $1
          AND run_id IN (SELECT id FROM harness_runs WHERE purpose <> 'task')`,
      [lease.runtime_id]
    );
    if (!lease.work_task_id) await client.query(
      `UPDATE tickets t
          SET assigned_runtime_id = NULL,
              locked_at = NULL,
              status = 'backlog',
              phase = ${phaseForStatusSql('backlog')},
              updated_at = NOW()
        WHERE t.assigned_runtime_id = $1
          AND t.status = 'in_progress'
          AND (t.pr_url IS NULL OR BTRIM(t.pr_url) = '')
          AND NOT EXISTS (
            SELECT 1 FROM harness_runs r
             WHERE r.ticket_id = t.id
               AND r.status = 'succeeded'
               AND (NULLIF(BTRIM(r.pr_url), '') IS NOT NULL
                    OR NULLIF(BTRIM(r.head_sha), '') IS NOT NULL)
          )`,
      [lease.runtime_id]
    );
    await client.query(
      `UPDATE agent_node_grants
          SET revoked_at = NOW()
        WHERE revoked_at IS NULL
          AND node_id = (SELECT node_id FROM agent_runtimes WHERE id = $1)`,
      [lease.runtime_id]
    );
    await client.query(
      `UPDATE agent_runtimes
          SET status = 'stopped',
              current_project_id = NULL,
              updated_at = NOW()
        WHERE id = $1`,
      [lease.runtime_id]
    );
    await client.query(
      `UPDATE agent_nodes
          SET status = 'revoked'
        WHERE id = (SELECT node_id FROM agent_runtimes WHERE id = $1)
          AND status <> 'revoked'`,
      [lease.runtime_id]
    );
  }
}

const instance = new PoolLeaseService();
module.exports = instance;
module.exports.PoolLeaseService = PoolLeaseService;
module.exports.TOKEN_PREFIX = TOKEN_PREFIX;
module.exports.ACTIVE_STATES = ACTIVE_STATES;
module.exports.TERMINAL_STATES = TERMINAL_STATES;
module.exports.isLeaseToken = isLeaseToken;
module.exports.generateToken = generateToken;
module.exports.hashToken = hashToken;
module.exports.sanitizeMetadata = sanitizeMetadata;
module.exports.normalizeLease = normalizeLease;
