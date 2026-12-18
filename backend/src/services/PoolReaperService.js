const { pool } = require('../db');
const PoolLeaseService = require('./PoolLeaseService');
const { loadPoolConfig } = require('./PoolConfig');
const logger = require('../utils/logger');

/**
 * fg-155: bounded lifecycle reaper for ephemeral pool leases.
 *
 * Runs at scheduler startup and on every scheduler tick (and can be called by
 * tests/operators with a driver). It:
 *   1. expires stale spawning/running leases after heartbeat loss;
 *   2. cancels queued/active leases affected by a harness kill switch;
 *   3. cleans leases in `cleanup` by revoking tokens, releasing runtime
 *      reservations and destroying label-scoped container/volume resources;
 *   4. removes orphaned vibecode.pool.* containers/volumes not backed by an
 *      active lease.
 *
 * It never prunes unlabeled resources or touches fixed-runtime deployments.
 */

const TERMINAL_STATES = new Set(['succeeded', 'failed', 'cancelled', 'expired']);

function terminalStateFor(lease, fallback = 'failed') {
  const metadata = lease && lease.metadata
    ? (typeof lease.metadata === 'string' ? safeJson(lease.metadata) : lease.metadata)
    : {};
  const value = metadata && metadata.terminal_state;
  return TERMINAL_STATES.has(value) ? value : fallback;
}

function safeJson(value) {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

class PoolReaperService {
  constructor({ leaseService = PoolLeaseService } = {}) {
    this.leaseService = leaseService;
  }

  async expireStaleLeases({ client = pool, limit = 20 } = {}) {
    const result = await client.query(
      `WITH stale AS (
         SELECT id
           FROM pool_leases
          WHERE state IN ('spawning', 'running')
            AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
          ORDER BY lease_expires_at NULLS FIRST
          LIMIT $1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE pool_leases l
          SET state = 'cleanup',
              token_hash = NULL,
              token_expires_at = NULL,
              error_code = COALESCE(l.error_code, 'LEASE_TIMEOUT'),
              metadata = l.metadata || jsonb_build_object(
                'terminal_state',
                COALESCE(NULLIF(l.metadata->>'terminal_state', ''), 'expired')
              )
         FROM stale s
        WHERE l.id = s.id
       RETURNING l.*`,
      [limit]
    );
    const rows = result.rows || [];
    for (const lease of rows) {
      await this.leaseService.releaseRuntimeResources(
        client,
        lease,
        'pool lease expired without heartbeat'
      ).catch((error) => {
        logger.warn(`Pool lease runtime release failed during expiry: ${error.message}`);
      });
      await this.leaseService.recordEvent(client, {
        leaseId: lease.id,
        projectId: lease.project_id,
        ticketId: lease.ticket_id,
        eventType: 'lease.expired',
        metadata: { error_code: lease.error_code || 'LEASE_TIMEOUT' },
      });
    }
    return rows;
  }

  async cancelKilledLeases({ client = pool, limit = 20 } = {}) {
    const result = await client.query(
      `WITH killed AS (
         SELECT l.id
           FROM pool_leases l
          WHERE l.state IN ('queued', 'spawning', 'running')
            AND EXISTS (
              SELECT 1 FROM harness_kill_switches k
               WHERE k.enabled = TRUE
                 AND (k.scope = 'global'
                      OR (k.scope = 'project' AND k.project_id = l.project_id))
            )
          ORDER BY l.created_at
          LIMIT $1
          FOR UPDATE OF l SKIP LOCKED
       )
       UPDATE pool_leases l
          SET state = 'cleanup',
              token_hash = NULL,
              token_expires_at = NULL,
              error_code = COALESCE(l.error_code, 'KILL_SWITCH'),
              metadata = l.metadata || jsonb_build_object('terminal_state', 'cancelled')
         FROM killed k
        WHERE l.id = k.id
       RETURNING l.*`,
      [limit]
    );
    const rows = result.rows || [];
    for (const lease of rows) {
      await this.leaseService.releaseRuntimeResources(
        client,
        lease,
        'pool lease cancelled by harness kill switch'
      ).catch((error) => {
        logger.warn(`Pool lease runtime release failed during kill switch: ${error.message}`);
      });
      await this.leaseService.recordEvent(client, {
        leaseId: lease.id,
        projectId: lease.project_id,
        ticketId: lease.ticket_id,
        eventType: 'lease.cancelled',
        metadata: { reason: 'kill_switch' },
      });
    }
    return rows;
  }

  /**
   * Atomically claim a bounded batch of cleanup rows by incrementing their
   * cleanup_attempts counter. Attempts are bounded; an alert is recorded once
   * a lease exceeds the configured cap.
   */
  async claimCleanupLeases({ client = pool, limit = 20, maxAttempts = 5 } = {}) {
    const result = await client.query(
      `WITH pending AS (
         SELECT id
           FROM pool_leases
          WHERE state = 'cleanup'
            AND cleanup_attempts < $2
            AND COALESCE((metadata->>'cleanup_alert')::boolean, FALSE) = FALSE
          ORDER BY COALESCE(finished_at, created_at) ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE pool_leases l
          SET cleanup_attempts = l.cleanup_attempts + 1,
              error_code = CASE
                WHEN l.error_code IS NULL THEN 'CLEANUP_PENDING'
                ELSE l.error_code
              END
         FROM pending p
        WHERE l.id = p.id
       RETURNING l.*`,
      [limit, maxAttempts]
    );
    return result.rows || [];
  }

  async markCleanupFailed({ client = pool, lease, error, maxAttempts = 5 } = {}) {
    const attempts = Number(lease.cleanup_attempts || 0);
    const exhausted = attempts >= maxAttempts;
    const safeError = String(error && error.message ? error.message : error || 'cleanup failed')
      .slice(0, 300);
    const result = await client.query(
      `UPDATE pool_leases
          SET error_code = 'CLEANUP_FAILED',
              metadata = metadata || $2::jsonb
        WHERE id = $1
      RETURNING *`,
      [
        lease.id,
        JSON.stringify({
          cleanup_alert: exhausted,
          cleanup_error: safeError,
        }),
      ]
    );
    await this.leaseService.recordEvent(client, {
      leaseId: lease.id,
      projectId: lease.project_id,
      ticketId: lease.ticket_id,
      eventType: exhausted ? 'lease.cleanup_alert' : 'lease.cleanup_failed',
      metadata: {
        attempts,
        max_attempts: maxAttempts,
        error: safeError,
      },
    });
    return {
      lease: result.rows?.[0] || null,
      alert: exhausted,
      attempts,
    };
  }

  async finalizeCleanup({ client = pool, lease } = {}) {
    const terminalState = terminalStateFor(lease, 'failed');
    const result = await client.query(
      `UPDATE pool_leases
          SET state = $2,
              finished_at = NOW(),
              container_id = NULL,
              workspace_key = NULL,
              token_hash = NULL,
              token_expires_at = NULL,
              error_code = CASE
                WHEN $2 = 'succeeded' THEN NULL
                ELSE error_code
              END,
              metadata = metadata || '{"cleanup_alert": false}'::jsonb
        WHERE id = $1
          AND state = 'cleanup'
      RETURNING *`,
      [lease.id, terminalState]
    );
    const updated = result.rows?.[0] || null;
    await this.leaseService.releaseRuntimeResources(
      client,
      lease,
      terminalState === 'succeeded' ? 'pool lease completed' : 'pool lease terminated'
    ).catch((error) => {
      logger.warn(`Pool lease runtime release failed during cleanup: ${error.message}`);
    });
    await this.leaseService.recordEvent(client, {
      leaseId: lease.id,
      projectId: lease.project_id,
      ticketId: lease.ticket_id,
      eventType: 'lease.cleaned',
      metadata: {
        state: terminalState,
        attempts: Number(lease.cleanup_attempts || 0),
      },
    });
    return updated;
  }

  async cleanupLease({ client = pool, drive, lease, maxAttempts = 5 } = {}) {
    // Always release runtime/run reservations before touching the driver; a
    // crashed container or temporary Docker outage must not hold budget.
    await this.leaseService.releaseRuntimeResources(
      client,
      lease,
      `pool lease ${terminalStateFor(lease, 'failed')}`
    ).catch((error) => {
      logger.warn(`Pool lease runtime release failed before cleanup: ${error.message}`);
    });

    try {
      if (!drive) throw new Error('Pool driver is not configured');
      await drive.cleanup(lease);
      return {
        ok: true,
        lease: await this.finalizeCleanup({ client, lease }),
      };
    } catch (error) {
      const failed = await this.markCleanupFailed({
        client,
        lease,
        error,
        maxAttempts,
      });
      return { ok: false, alert: failed.alert, error: error.message };
    }
  }

  async cleanupPending({ client = pool, driver, limit = 20, maxAttempts = 5 } = {}) {
    const leases = await this.claimCleanupLeases({ client, limit, maxAttempts });
    const summary = { cleaned: 0, failed: 0, alerts: 0 };
    for (const lease of leases) {
      const result = await this.cleanupLease({
        client,
        drive: driver,
        lease,
        maxAttempts,
      });
      if (result.ok) summary.cleaned += 1;
      else {
        summary.failed += 1;
        if (result.alert) summary.alerts += 1;
      }
    }
    return summary;
  }

  async reapOrphans({ client = pool, driver, limit = 20 } = {}) {
    if (!driver || typeof driver.listPoolResources !== 'function') {
      return { removed: 0, scanned: 0 };
    }
    const [resources, activeResult] = await Promise.all([
      driver.listPoolResources(),
      client.query(
        `SELECT id FROM pool_leases WHERE state IN ('queued', 'spawning', 'running')`
      ),
    ]);
    const activeIds = new Set((activeResult.rows || []).map((row) => String(row.id)));
    const all = Array.isArray(resources) ? resources : [];
    const orphans = all.filter((resource) => (
      !resource.leaseId || !activeIds.has(String(resource.leaseId))
    ));
    let removed = 0;
    for (const resource of orphans.slice(0, limit)) {
      try {
        await driver.removeOrphanResource(resource);
        removed += 1;
        await this.leaseService.recordEvent(client, {
          leaseId: resource.leaseId || null,
          projectId: null,
          ticketId: null,
          eventType: 'lease.orphan_removed',
          metadata: {
            kind: resource.kind,
            resource_id: resource.id,
            lease_id: resource.leaseId,
          },
        });
      } catch (error) {
        logger.warn(`Pool orphan removal failed for ${resource.kind} ${resource.id}: ${error.message}`);
      }
    }
    return { removed, scanned: all.length, orphans: orphans.length };
  }

  async reapOnce({
    driver = null,
    config = loadPoolConfig(),
    limit = config.maxReapPerTick,
    client = pool,
  } = {}) {
    const maxAttempts = config.maxCleanupAttempts;
    const expired = await this.expireStaleLeases({ client, limit });
    const killed = await this.cancelKilledLeases({ client, limit });
    const cleanup = await this.cleanupPending({
      client,
      driver,
      limit,
      maxAttempts,
    });
    let orphans = { removed: 0, scanned: 0, orphans: 0 };
    try {
      orphans = await this.reapOrphans({ client, driver, limit });
    } catch (error) {
      logger.warn(`Pool orphan sweep failed: ${error.message}`);
      orphans = { removed: 0, scanned: 0, orphans: 0, error: error.message };
    }
    return {
      expired: expired.length,
      killed: killed.length,
      cleaned: cleanup.cleaned,
      cleanupFailed: cleanup.failed,
      cleanupAlerts: cleanup.alerts,
      orphansRemoved: orphans.removed,
      orphansScanned: orphans.scanned,
    };
  }

  /**
   * Graceful shutdown: stop accepting work and cancel all still-active leases,
   * then cleanup a bounded batch immediately. Unfinished cleanup stays durable
   * for the next process's startup reaper.
   */
  async shutdownActive({
    driver = null,
    client = pool,
    limit = 1000,
    config = loadPoolConfig(),
  } = {}) {
    const result = await client.query(
      `UPDATE pool_leases
          SET state = 'cleanup',
              token_hash = NULL,
              token_expires_at = NULL,
              error_code = COALESCE(error_code, 'SCHEDULER_SHUTDOWN'),
              metadata = metadata || jsonb_build_object('terminal_state', 'cancelled')
        WHERE state IN ('queued', 'spawning', 'running')
      RETURNING *`,
      []
    );
    const leases = result.rows || [];
    for (const lease of leases.slice(0, limit)) {
      await this.leaseService.releaseRuntimeResources(
        client,
        lease,
        'pool scheduler shutdown'
      ).catch(() => {});
      await this.leaseService.recordEvent(client, {
        leaseId: lease.id,
        projectId: lease.project_id,
        ticketId: lease.ticket_id,
        eventType: 'lease.cancelled',
        metadata: { reason: 'scheduler_shutdown' },
      });
    }
    const cleanup = await this.cleanupPending({
      client,
      driver,
      limit: Math.min(limit, config.maxReapPerTick),
      maxAttempts: config.maxCleanupAttempts,
    });
    return { cancelled: leases.length, cleaned: cleanup.cleaned, cleanupFailed: cleanup.failed };
  }
}

const instance = new PoolReaperService();
module.exports = instance;
module.exports.PoolReaperService = PoolReaperService;
module.exports.terminalStateFor = terminalStateFor;
