jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

const { pool } = require('../db');
const { PoolReaperService } = require('../services/PoolReaperService');
const PoolLeaseService = require('../services/PoolLeaseService');

function config(overrides = {}) {
  return {
    maxReapPerTick: 5,
    maxCleanupAttempts: 3,
    ...overrides,
  };
}

function lease(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    project_id: 10,
    ticket_id: 42,
    role: 'worker',
    state: 'cleanup',
    runtime_id: 71,
    container_id: 'container-1',
    workspace_key: 'lease-11111111-1111-4111-8111-111111111111',
    cleanup_attempts: 1,
    error_code: null,
    metadata: {},
    ...overrides,
  };
}

function makeReaper() {
  const leaseService = {
    recordEvent: jest.fn().mockResolvedValue({ id: 1 }),
    releaseRuntimeResources: jest.fn().mockResolvedValue(),
  };
  return {
    reaper: new PoolReaperService({ leaseService }),
    leaseService,
  };
}

describe('fg-155 pool reaper lifecycle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
  });

  test('FR2 expires stale spawning/running leases, revokes token and releases budget', async () => {
    const { reaper, leaseService } = makeReaper();
    pool.query.mockResolvedValueOnce({
      rows: [lease({
        state: 'cleanup',
        error_code: 'LEASE_TIMEOUT',
        metadata: { terminal_state: 'expired' },
      })],
    });
    const rows = await reaper.expireStaleLeases({ client: pool, limit: 5 });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("state IN ('spawning', 'running')");
    expect(sql).toContain('lease_expires_at < NOW()');
    expect(sql).toContain("state = 'cleanup'");
    expect(sql).toContain('token_hash = NULL');
    expect(sql).toContain("jsonb_build_object(");
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(params).toEqual([5]);
    expect(rows).toHaveLength(1);
    expect(leaseService.releaseRuntimeResources).toHaveBeenCalledWith(
      pool,
      expect.objectContaining({ id: rows[0].id }),
      'pool lease expired without heartbeat'
    );
    expect(leaseService.recordEvent).toHaveBeenCalledWith(pool, expect.objectContaining({
      eventType: 'lease.expired',
    }));
  });

  test('NFR2 kill switch cancels queued/active leases and clears token', async () => {
    const { reaper, leaseService } = makeReaper();
    pool.query.mockResolvedValueOnce({
      rows: [lease({
        state: 'cleanup',
        error_code: 'KILL_SWITCH',
        metadata: { terminal_state: 'cancelled' },
      })],
    });
    const rows = await reaper.cancelKilledLeases({ client: pool, limit: 5 });
    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain('FROM harness_kill_switches');
    expect(sql).toContain("metadata = l.metadata || jsonb_build_object('terminal_state', 'cancelled')");
    expect(rows).toHaveLength(1);
    expect(leaseService.releaseRuntimeResources).toHaveBeenCalledWith(
      pool,
      expect.anything(),
      'pool lease cancelled by harness kill switch'
    );
    expect(leaseService.recordEvent).toHaveBeenCalledWith(pool, expect.objectContaining({
      eventType: 'lease.cancelled',
    }));
  });

  test('FR2 cleanup success finalizes succeeded/failed/cancelled/expired without reuse', async () => {
    for (const terminalState of ['succeeded', 'failed', 'cancelled', 'expired']) {
      jest.clearAllMocks();
      const { reaper, leaseService } = makeReaper();
      const cleaned = lease({
        metadata: { terminal_state: terminalState },
        cleanup_attempts: 2,
      });
      pool.query
        .mockResolvedValueOnce({ rows: [cleaned] })
        .mockResolvedValueOnce({
          rows: [{ ...cleaned, state: terminalState, container_id: null }],
        });
      const driver = { cleanup: jest.fn().mockResolvedValue({}) };
      const summary = await reaper.cleanupPending({
        client: pool,
        driver,
        limit: 5,
        maxAttempts: 3,
      });
      expect(summary.cleaned).toBe(1);
      expect(driver.cleanup).toHaveBeenCalledWith(expect.objectContaining({
        id: cleaned.id,
        workspace_key: expect.stringContaining('lease-'),
      }));
      const finalizeCall = pool.query.mock.calls[1];
      expect(finalizeCall[0]).toContain('container_id = NULL');
      expect(finalizeCall[0]).toContain('workspace_key = NULL');
      expect(finalizeCall[0]).toContain("state = $2");
      expect(finalizeCall[1]).toEqual([cleaned.id, terminalState]);
      expect(leaseService.releaseRuntimeResources).toHaveBeenCalled();
      expect(leaseService.recordEvent).toHaveBeenCalledWith(pool, expect.objectContaining({
        eventType: 'lease.cleaned',
      }));
    }
  });

  test('NFR2 cleanup failure retries are bounded and surface an alert event', async () => {
    const { reaper, leaseService } = makeReaper();
    const pending = lease({ cleanup_attempts: 3 });
    pool.query
      .mockResolvedValueOnce({ rows: [pending] })
      .mockResolvedValueOnce({ rows: [{ ...pending, error_code: 'CLEANUP_FAILED' }] });
    const driver = { cleanup: jest.fn().mockRejectedValue(new Error('daemon unavailable')) };
    const summary = await reaper.cleanupPending({
      client: pool,
      driver,
      limit: 5,
      maxAttempts: 3,
    });
    expect(summary).toEqual({ cleaned: 0, failed: 1, alerts: 1 });
    const failedUpdate = pool.query.mock.calls[1];
    expect(failedUpdate[0]).toContain("error_code = 'CLEANUP_FAILED'");
    expect(JSON.parse(failedUpdate[1][1])).toMatchObject({
      cleanup_alert: true,
      cleanup_error: 'daemon unavailable',
    });
    expect(leaseService.recordEvent).toHaveBeenCalledWith(pool, expect.objectContaining({
      eventType: 'lease.cleanup_alert',
    }));
  });

  test('NFR2 cleanup claims are bounded by limit/maxAttempts and skip alerted rows', async () => {
    const { reaper } = makeReaper();
    await reaper.claimCleanupLeases({ client: pool, limit: 4, maxAttempts: 2 });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('cleanup_attempts < $2');
    expect(sql).toContain("COALESCE((metadata->>'cleanup_alert')::boolean, FALSE) = FALSE");
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('cleanup_attempts = l.cleanup_attempts + 1');
    expect(params).toEqual([4, 2]);
  });

  test('FR2/NFR2 orphan reaper removes only label-scoped resources without active leases', async () => {
    const { reaper, leaseService } = makeReaper();
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 'active-lease' }],
    });
    const driver = {
      listPoolResources: jest.fn().mockResolvedValue([
        { kind: 'container', id: 'c-active', leaseId: 'active-lease' },
        { kind: 'container', id: 'c-stale', leaseId: 'dead-lease' },
        { kind: 'volume', id: 'v-unknown', leaseId: null },
      ]),
      removeOrphanResource: jest.fn().mockResolvedValue(true),
    };
    const summary = await reaper.reapOrphans({ client: pool, driver, limit: 10 });
    expect(summary).toEqual({ removed: 2, scanned: 3, orphans: 2 });
    expect(driver.removeOrphanResource).toHaveBeenCalledTimes(2);
    expect(driver.removeOrphanResource).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c-active' })
    );
    expect(leaseService.recordEvent).toHaveBeenCalledWith(pool, expect.objectContaining({
      eventType: 'lease.orphan_removed',
    }));
  });

  test('FR2/NFR2 reaper tick is bounded and shutdown cancels active leases', async () => {
    const { reaper, leaseService } = makeReaper();
    const driver = { cleanup: jest.fn().mockResolvedValue({}) };
    pool.query.mockResolvedValue({ rows: [] });
    const tick = await reaper.reapOnce({
      driver,
      config: config({ maxReapPerTick: 2, maxCleanupAttempts: 3 }),
    });
    expect(tick.expired).toBe(0);
    expect(pool.query.mock.calls.every(([, params]) => (
      !params || params[0] === undefined || params[0] <= 2
    ))).toBe(true);

    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({
        rows: [lease({ state: 'running' })],
      })
      .mockResolvedValueOnce({
        rows: [lease({ state: 'cleanup', metadata: { terminal_state: 'cancelled' } })],
      })
      .mockResolvedValueOnce({ rows: [{ state: 'cancelled' }] });
    const shutdown = await reaper.shutdownActive({
      driver,
      client: pool,
      limit: 1,
      config: config(),
    });
    expect(shutdown.cancelled).toBe(1);
    expect(shutdown.cleaned).toBe(1);
    expect(leaseService.recordEvent).toHaveBeenCalledWith(pool, expect.objectContaining({
      eventType: 'lease.cancelled',
    }));
  });

  test('FR4 PoolLeaseService releases active harness budget reservations and stops runtime', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await PoolLeaseService.releaseRuntimeResources(
      client,
      { runtime_id: 71 },
      'pool lease expired'
    );
    const sqls = client.query.mock.calls.map(([sql]) => sql);
    expect(sqls[0]).toContain('UPDATE harness_runs');
    expect(sqls[0]).toContain('budget_reserved_usd = 0');
    expect(sqls[0]).toContain("status = 'running'");
    expect(sqls[1]).toContain('DELETE FROM harness_leases WHERE runtime_id = $1');
    expect(sqls[2]).toContain('UPDATE tickets t');
    expect(sqls[2]).toContain("status = 'backlog'");
    expect(sqls[2]).toContain('assigned_runtime_id = $1');
    expect(sqls[3]).toContain('UPDATE agent_node_grants');
    expect(sqls[3]).toContain('SET revoked_at = NOW()');
    expect(sqls[4]).toContain('UPDATE agent_runtimes');
    expect(sqls[4]).toContain("SET status = 'stopped'");
    expect(sqls[4]).toContain('current_project_id = NULL');
    expect(sqls[5]).toContain('UPDATE agent_nodes');
    expect(sqls[5]).toContain("SET status = 'revoked'");
  });
});
