jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

const { pool } = require('../db');
const {
  PoolSchedulerService,
  chooseFairCandidates,
  classifyAdmissionError,
} = require('../services/PoolSchedulerService');
const RAW_TOKEN = `pl_${'z'.repeat(43)}`;

function config(overrides = {}) {
  return {
    enabled: true,
    maxWorkers: 2,
    projectMaxWorkers: 0,
    maxQueued: 4,
    maxReapPerTick: 5,
    maxCleanupAttempts: 5,
    tickIntervalMs: 1000,
    leaseTtlSeconds: 900,
    tokenTtlSeconds: 600,
    containerImage: `vibecode-agent@sha256:${'a'.repeat(64)}`,
    containerNetwork: 'vibecode_default',
    dockerUrl: 'http://docker-proxy:2375',
    backendUrl: 'http://api:3001',
    workspaceRoot: '/repos',
    containerUser: '100:101',
    cpus: 2,
    memoryMb: 1024,
    pidsLimit: 256,
    tmpfsMb: 64,
    maxProjectsPerTick: 10,
    ...overrides,
  };
}

function makeService(overrides = {}) {
  const leaseService = {
    recordEvent: jest.fn().mockResolvedValue({ id: 1 }),
    releaseRuntimeResources: jest.fn().mockResolvedValue(),
    mintToken: jest.fn().mockResolvedValue({
      token: RAW_TOKEN,
      expiresAt: new Date(Date.now() + 600000),
      lease: { id: 'lease-1' },
    }),
    ...(overrides.leaseService || {}),
  };
  const reaper = {
    reapOnce: jest.fn().mockResolvedValue({
      expired: 0,
      killed: 0,
      cleaned: 0,
      cleanupFailed: 0,
      cleanupAlerts: 0,
      orphansRemoved: 0,
    }),
    cleanupLease: jest.fn().mockResolvedValue({ ok: true }),
    shutdownActive: jest.fn().mockResolvedValue({ cancelled: 0, cleaned: 0 }),
    ...(overrides.reaper || {}),
  };
  const budgetService = {
    getPolicy: jest.fn().mockResolvedValue({
      killSwitch: null,
      quotas: { projectMaxConcurrentRuns: 2, dailyCostUsd: 20 },
      dailySpendUsd: 0,
    }),
    assertCanStart: jest.fn().mockResolvedValue({}),
    ...(overrides.budgetService || {}),
  };
  const privacyService = {
    assertProviderAllowed: jest.fn().mockResolvedValue({}),
    ...(overrides.privacyService || {}),
  };
  const ticketService = {
    findBacklog: jest.fn().mockResolvedValue([]),
    ...(overrides.ticketService || {}),
  };
  const service = new PoolSchedulerService({
    configLoader: () => config(overrides.config || {}),
    leaseService,
    reaper,
    budgetService,
    privacyService,
    ticketService,
  });
  return { service, leaseService, reaper, budgetService, privacyService, ticketService };
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

describe('fg-155 pool scheduler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
    pool.connect.mockResolvedValue({
      query: jest.fn().mockResolvedValue({ rows: [] }),
      release: jest.fn(),
    });
  });

  describe('FR1 fair-share selection', () => {
    test('interleaves projects and breaks ties by oldest ticket id', () => {
      const selected = chooseFairCandidates([
        {
          projectId: 1,
          active: 0,
          cap: 2,
          tickets: [
            { id: 12, createdAt: '2026-01-02' },
            { id: 11, createdAt: '2026-01-01' },
          ],
        },
        {
          projectId: 2,
          active: 0,
          cap: 2,
          tickets: [{ id: 21, createdAt: '2026-01-01' }],
        },
      ], { slots: 3 });

      expect(selected.map((item) => item.ticket.id)).toEqual([11, 21, 12]);
    });

    test('prevents starvation using least-recently-served and active load', () => {
      const lastServedAt = new Map([['1', 1000], ['2', 0]]);
      const selected = chooseFairCandidates([
        { projectId: 1, active: 0, cap: 4, tickets: [{ id: 1 }, { id: 2 }] },
        { projectId: 2, active: 0, cap: 4, tickets: [{ id: 3 }, { id: 4 }] },
      ], { slots: 2, lastServedAt });

      expect(selected.map((item) => item.projectId)).toEqual([2, 1]);

      const capped = chooseFairCandidates([
        { projectId: 1, active: 2, cap: 2, tickets: [{ id: 1 }] },
        { projectId: 2, active: 0, cap: 2, tickets: [{ id: 2 }] },
      ], { slots: 2 });
      expect(capped.map((item) => item.projectId)).toEqual([2]);
    });

    test('orders higher-priority tickets ahead of older low-priority ones', () => {
      const selected = chooseFairCandidates([
        {
          projectId: 1,
          active: 0,
          cap: 2,
          tickets: [
            { id: 1, priority: 'low', createdAt: '2026-01-01' },
            { id: 2, priority: 'high', createdAt: '2026-01-05' },
          ],
        },
      ], { slots: 2 });
      expect(selected.map((item) => item.ticket.id)).toEqual([2, 1]);
    });

    test('returns nothing for disabled/zero slots', () => {
      expect(chooseFairCandidates([{ projectId: 1, tickets: [{ id: 1 }] }], { slots: 0 }))
        .toEqual([]);
    });
  });

  describe('FR1/NFR2 admission and claiming', () => {
    test('NFR3 is disabled by default without touching reaper or driver', async () => {
      const { service, reaper } = makeService({ config: { enabled: false } });
      const result = await service.runTick({ force: false });
      expect(result.skipped).toBe('disabled');
      expect(reaper.reapOnce).not.toHaveBeenCalled();
      expect(pool.query).not.toHaveBeenCalled();
    });

    test('FR1 respects global/per-project caps, policy denials and fair selection', async () => {
      const { service, leaseService, budgetService, privacyService, ticketService } = makeService({
        config: { maxWorkers: 3, maxQueued: 6 },
      });
      service.resolveModel = jest.fn().mockImplementation(async (projectId) => ({
        projectId,
        projectOwnerId: 7,
        modelId: 9,
        model: `model-${projectId}`,
        providerType: 'claude',
        baseUrl: 'https://api.example.test',
        credentialName: 'acme',
        modelRef: `acme/model-${projectId}`,
      }));
      budgetService.getPolicy.mockImplementation(async (projectId) => {
        if (projectId === 1) {
          return {
            killSwitch: { enabled: true },
            quotas: { projectMaxConcurrentRuns: 2 },
          };
        }
        if (projectId === 3) {
          return {
            killSwitch: null,
            quotas: { projectMaxConcurrentRuns: 1 },
          };
        }
        return {
          killSwitch: null,
          quotas: { projectMaxConcurrentRuns: 2 },
        };
      });
      ticketService.findBacklog.mockImplementation(async (projectId) => {
        if (projectId === 2) {
          return [
            { id: 201, projectId: 2, status: 'backlog', createdAt: '2026-01-01' },
            { id: 203, projectId: 2, status: 'backlog', prUrl: 'https://example/pr/1' },
            { id: 204, projectId: 2, status: 'backlog', ready: false },
          ];
        }
        if (projectId === 3) {
          return [
            { id: 301, projectId: 3, status: 'backlog', createdAt: '2026-01-02' },
            { id: 302, projectId: 3, status: 'backlog', createdAt: '2026-01-03' },
          ];
        }
        if (projectId === 4) {
          return [{ id: 401, projectId: 4, status: 'backlog', createdAt: '2026-01-01' }];
        }
        return [];
      });

      pool.query.mockImplementation(async (sql) => {
        if (sql.includes("state IN ('queued', 'spawning', 'running')")
            && sql.includes('SELECT id, project_id, ticket_id, state')) {
          // One active lease already consumes project 3's cap of 1 and one
          // global slot; project 2 has capacity.
          return {
            rows: [{ id: 'active', project_id: 3, ticket_id: 999, state: 'running' }],
          };
        }
        if (sql.includes('SELECT DISTINCT t.project_id')) {
          return { rows: [{ project_id: 1 }, { project_id: 2 }, { project_id: 3 }, { project_id: 4 }] };
        }
        return { rows: [] };
      });

      const claimSpy = jest.spyOn(service, 'claimLease').mockImplementation(async ({
        ticketId,
        projectId,
        model,
      }) => ({
        id: `lease-${ticketId}`,
        project_id: projectId,
        ticket_id: ticketId,
        state: 'queued',
        model_id: model.modelId,
        provider: model.providerType,
        model: model.model,
      }));

      // 1 active + maxWorkers 3 leaves 2 slots. Project 1 is killed; project 3
      // is at cap; projects 2 and 4 each get one fair slot.
      const claimed = await service.claimEligibleLeases({ config: service.getConfig() });
      expect(claimed.map((lease) => lease.ticket_id)).toEqual([201, 401]);
      expect(claimSpy).toHaveBeenCalledTimes(2);
      expect(leaseService.recordEvent).toHaveBeenCalledWith(
        pool,
        expect.objectContaining({
          projectId: 1,
          eventType: 'lease.admission_denied',
          metadata: { reason: 'kill_switch' },
        })
      );
      expect(privacyService.assertProviderAllowed).toHaveBeenCalled();
    });

    test('FR1/FR3 denies projects without model or privacy approval with audited reasons', async () => {
      const { service, leaseService, privacyService, ticketService } = makeService({
        config: { maxWorkers: 2, maxQueued: 4 },
      });
      service.resolveModel = jest.fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          projectOwnerId: 7,
          modelId: 9,
          model: 'm',
          providerType: 'openai',
          baseUrl: 'https://api.example.test',
          credentialName: 'acme',
          modelRef: 'acme/m',
        });
      privacyService.assertProviderAllowed.mockRejectedValueOnce(
        new Error('Provider is not allowed by privacy policy')
      );
      pool.query.mockImplementation(async (sql) => {
        if (sql.includes('SELECT DISTINCT t.project_id')) {
          return { rows: [{ project_id: 1 }, { project_id: 2 }] };
        }
        return { rows: [] };
      });
      const claimSpy = jest.spyOn(service, 'claimLease');
      await service.claimEligibleLeases({ config: service.getConfig() });

      expect(claimSpy).not.toHaveBeenCalled();
      expect(ticketService.findBacklog).not.toHaveBeenCalled();
      const reasons = leaseService.recordEvent.mock.calls
        .filter(([, payload]) => payload.eventType === 'lease.admission_denied')
        .map(([, payload]) => payload.metadata.reason);
      expect(reasons).toEqual(['model_unavailable', 'privacy_denied']);
    });

    test('FR1 atomic claim rejects already-active/taken tickets and uses ON CONFLICT', async () => {
      const { service, leaseService } = makeService();
      const model = {
        projectOwnerId: 7,
        modelId: 9,
        model: 'm',
        providerType: 'claude',
        baseUrl: null,
        credentialName: 'acme',
        modelRef: 'acme/m',
      };

      const activeLeaseClient = {
        query: jest.fn(async (sql) => {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('FOR UPDATE')) {
            return {
              rows: [{
                id: 42,
                project_id: 5,
                status: 'backlog',
                assigned_runtime_id: null,
                pr_url: null,
              }],
            };
          }
          if (sql.includes('FROM pool_leases')) return { rows: [{ '?column?': 1 }] };
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      pool.connect.mockResolvedValueOnce(activeLeaseClient);
      expect(await service.claimLease({
        ticketId: 42, projectId: 5, model,
      })).toBeNull();
      expect(activeLeaseClient.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO pool_leases')))
        .toBe(false);

      const insertClient = {
        query: jest.fn(async (sql, params) => {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('FOR UPDATE')) {
            return {
              rows: [{
                id: 42,
                project_id: 5,
                status: 'backlog',
                assigned_runtime_id: null,
                pr_url: null,
              }],
            };
          }
          if (sql.includes('FROM pool_leases')) return { rows: [] };
          if (sql.includes('FROM harness_runs')) return { rows: [] };
          if (sql.includes('INSERT INTO pool_leases')) {
            expect(sql).toContain('ON CONFLICT DO NOTHING');
            return {
              rows: [{
                id: params[0],
                project_id: params[1],
                ticket_id: params[2],
                role: 'worker',
                state: 'queued',
                model_id: params[3],
                provider: params[4],
                model: params[5],
                metadata: params[6],
                cleanup_attempts: 0,
              }],
            };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      pool.connect.mockResolvedValueOnce(insertClient);
      const lease = await service.claimLease({ ticketId: 42, projectId: 5, model });
      expect(lease.state).toBe('queued');
      expect(lease.ticket_id).toBe(42);
      expect(lease.metadata).toMatchObject({ model_ref: 'acme/m', project_owner_id: 7 });
      expect(leaseService.recordEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ eventType: 'lease.queued' })
      );

      // ON CONFLICT DO NOTHING returning no row is treated as an idempotent
      // conflict (another tick claimed the same ticket first).
      const conflictClient = clone(insertClient);
      conflictClient.query = jest.fn(async (sql) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('FOR UPDATE')) {
          return {
            rows: [{
              id: 42,
              project_id: 5,
              status: 'backlog',
              assigned_runtime_id: null,
              pr_url: null,
            }],
          };
        }
        if (sql.includes('FROM pool_leases')) return { rows: [] };
        if (sql.includes('FROM harness_runs')) return { rows: [] };
        if (sql.includes('INSERT INTO pool_leases')) return { rows: [] };
        return { rows: [] };
      });
      conflictClient.release = jest.fn();
      pool.connect.mockResolvedValueOnce(conflictClient);
      expect(await service.claimLease({ ticketId: 42, projectId: 5, model })).toBeNull();
    });
  });

  describe('FR2/FR4 spawn and lifecycle', () => {
    test('spawns one fresh lease with lease-scoped token and marks it running', async () => {
      const { service, reaper, budgetService, leaseService } = makeService();
      const rawLease = {
        id: '11111111-1111-4111-8111-111111111111',
        project_id: 5,
        ticket_id: 42,
        role: 'worker',
        state: 'queued',
        model_id: 9,
        provider: 'claude',
        model: 'sonnet',
        metadata: JSON.stringify({ model_ref: 'acme/sonnet', project_owner_id: 7 }),
        cleanup_attempts: 0,
      };
      const provisionedLease = {
        ...rawLease,
        state: 'spawning',
        runtime_id: 71,
        workspace_key: `lease-${rawLease.id}`,
        lease_expires_at: new Date(Date.now() + 900000),
        metadata: JSON.stringify({
          model_ref: 'acme/sonnet',
          project_owner_id: 7,
          node_id: 51,
        }),
      };
      jest.spyOn(service, 'provisionLeaseRuntime').mockResolvedValue({
        lease: provisionedLease,
        runtime: { id: 71, node_id: 51 },
        node: { id: 51 },
        token: RAW_TOKEN,
        tokenExpiresAt: new Date(Date.now() + 600000),
      });
      jest.spyOn(service, 'markLeaseRunning').mockResolvedValue({
        ...provisionedLease,
        state: 'running',
        container_id: 'container-1',
      });
      const specCalls = [];
      const driver = {
        spawn: jest.fn(async (lease, spec) => {
          specCalls.push({ lease, spec });
          return {
            containerId: 'container-1',
            containerName: `vibecode-pool-${lease.id}`,
            volumeName: `vibecode-pool-${lease.id}`,
          };
        }),
      };

      const result = await service.spawnLease(rawLease, driver, config());
      expect(result.spawned).toBe(true);
      expect(budgetService.assertCanStart).toHaveBeenCalledWith({
        projectId: 5,
        ticketId: 42,
        runtimeId: 71,
        model: 'sonnet',
      });
      expect(driver.spawn).toHaveBeenCalledTimes(1);
      expect(specCalls[0].spec).toMatchObject({
        token: RAW_TOKEN,
        runtimeId: 71,
        nodeId: 51,
        modelRef: 'acme/sonnet',
      });
      expect(specCalls[0].lease.runtime_id).toBe(71);
      expect(reaper.cleanupLease).not.toHaveBeenCalled();
      const spawnedEvent = leaseService.recordEvent.mock.calls.find(
        ([, payload]) => payload.eventType === 'lease.spawned'
      );
      expect(spawnedEvent).toBeDefined();
      const eventText = JSON.stringify(spawnedEvent[1]);
      expect(eventText).not.toContain(RAW_TOKEN);
      expect(eventText).not.toContain('api_key');
    });

    test('budget/kill-switch admission denies before spawn and cleans up', async () => {
      const { service, reaper, budgetService, leaseService } = makeService();
      const rawLease = {
        id: '22222222-2222-4222-8222-222222222222',
        project_id: 5,
        ticket_id: 42,
        role: 'worker',
        state: 'queued',
        model_id: 9,
        provider: 'claude',
        model: 'sonnet',
        metadata: JSON.stringify({ model_ref: 'acme/sonnet', project_owner_id: 7 }),
      };
      const provisioningLease = {
        ...rawLease,
        state: 'spawning',
        runtime_id: 71,
        workspace_key: `lease-${rawLease.id}`,
      };
      jest.spyOn(service, 'provisionLeaseRuntime').mockResolvedValue({
        lease: provisioningLease,
        runtime: { id: 71, node_id: 51 },
        node: { id: 51 },
        token: RAW_TOKEN,
      });
      budgetService.assertCanStart.mockRejectedValueOnce(
        new Error('Harness kill switch is enabled: incident')
      );
      pool.query.mockImplementation(async (sql, params) => {
        if (sql.includes("SET state = 'cleanup'")) {
          return { rows: [{ ...provisioningLease, state: 'cleanup', error_code: params[1] }] };
        }
        return { rows: [] };
      });
      const driver = { spawn: jest.fn() };
      const result = await service.spawnLease(rawLease, driver, config());
      expect(result).toMatchObject({ spawned: false, reason: 'KILL_SWITCH' });
      expect(driver.spawn).not.toHaveBeenCalled();
      expect(reaper.cleanupLease).toHaveBeenCalled();
      expect(leaseService.releaseRuntimeResources).toHaveBeenCalled();
      expect(classifyAdmissionError(new Error('Harness kill switch is enabled')))
        .toBe('KILL_SWITCH');
    });

    test('spawn failure transitions to bounded cleanup and never leaks token to events', async () => {
      const { service, reaper, leaseService } = makeService();
      const rawLease = {
        id: '33333333-3333-4333-8333-333333333333',
        project_id: 5,
        ticket_id: 42,
        role: 'worker',
        state: 'queued',
        model_id: 9,
        provider: 'claude',
        model: 'sonnet',
        metadata: JSON.stringify({ model_ref: 'acme/sonnet', project_owner_id: 7 }),
      };
      const provisioningLease = {
        ...rawLease,
        state: 'spawning',
        runtime_id: 71,
        workspace_key: `lease-${rawLease.id}`,
      };
      jest.spyOn(service, 'provisionLeaseRuntime').mockResolvedValue({
        lease: provisioningLease,
        runtime: { id: 71, node_id: 51 },
        node: { id: 51 },
        token: RAW_TOKEN,
      });
      pool.query.mockImplementation(async (sql, params) => {
        if (sql.includes("SET state = 'cleanup'")) {
          return { rows: [{ ...provisioningLease, state: 'cleanup', error_code: params[1] }] };
        }
        return { rows: [] };
      });
      const driver = {
        spawn: jest.fn().mockRejectedValue(new Error(`docker failed with ${RAW_TOKEN}`)),
      };
      const result = await service.spawnLease(rawLease, driver, config());
      expect(result).toMatchObject({ spawned: false, reason: 'SPAWN_FAILED' });
      expect(reaper.cleanupLease).toHaveBeenCalledWith(expect.objectContaining({
        lease: expect.objectContaining({ state: 'cleanup' }),
      }));
      const events = JSON.stringify(leaseService.recordEvent.mock.calls);
      expect(events).not.toContain(RAW_TOKEN);
    });

    test('runTick executes reaper, claims and spawns bounded work', async () => {
      const { service, reaper } = makeService({ config: { maxWorkers: 2, maxQueued: 4 } });
      const claimedLease = { id: 'lease-tick', project_id: 5, ticket_id: 42, state: 'queued' };
      jest.spyOn(service, 'claimEligibleLeases').mockResolvedValue([claimedLease]);
      jest.spyOn(service, 'spawnQueuedLeases').mockResolvedValue({
        spawned: 1,
        failed: 0,
        leases: [claimedLease],
      });
      const driver = { spawn: jest.fn() };
      const result = await service.runTick({ driver });
      expect(reaper.reapOnce).toHaveBeenCalledWith(expect.objectContaining({
        driver,
        config: expect.objectContaining({ maxWorkers: 2 }),
      }));
      expect(result).toMatchObject({
        skipped: null,
        claimed: 1,
        spawned: 1,
        failed: 0,
      });
    });

    test('NFR2 graceful stop is idempotent and cleans active leases', async () => {
      const { service, reaper } = makeService();
      service.getDriver = jest.fn(() => ({ spawn: jest.fn() }));
      const result = await service.stop({ cleanup: true });
      expect(result).toEqual({ cancelled: 0, cleaned: 0 });
      expect(reaper.shutdownActive).toHaveBeenCalled();
      expect(await service.runTick()).toMatchObject({ skipped: 'stopped' });
    });

    test('NFR2 disabling the scheduler startup cleans pre-existing active/cleanup leases', async () => {
      const { service, reaper } = makeService({ config: { enabled: false } });
      pool.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      expect(await service.cleanupDisabledPool({ driver: { spawn: jest.fn() } }))
        .toMatchObject({ done: true });
      expect(reaper.shutdownActive).not.toHaveBeenCalled();

      pool.query
        .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] })
        .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
      reaper.shutdownActive.mockResolvedValueOnce({ cancelled: 1, cleaned: 1, cleanupFailed: 0 });
      const cleaned = await service.cleanupDisabledPool({ driver: { spawn: jest.fn() } });
      expect(cleaned).toMatchObject({ cancelled: 1, cleaned: 1 });
      expect(reaper.shutdownActive).toHaveBeenCalled();

      // stop() must also clean up when disabled (rollback / restart path).
      await service.stop({ cleanup: true, driver: { spawn: jest.fn() } });
      expect(reaper.shutdownActive).toHaveBeenCalledTimes(2);
    });

    test('FR1/FR2 spawn conflict from another scheduler instance does not cancel its lease', async () => {
      const { service, reaper } = makeService();
      const rawLease = {
        id: '44444444-4444-4444-8444-444444444444',
        project_id: 5,
        ticket_id: 42,
        role: 'worker',
        state: 'queued',
        model_id: 9,
        provider: 'claude',
        model: 'sonnet',
        metadata: JSON.stringify({ model_ref: 'acme/sonnet', project_owner_id: 7 }),
      };
      jest.spyOn(service, 'provisionLeaseRuntime').mockRejectedValueOnce(
        new (require('../errors/HttpError').ConflictError)('Pool lease is no longer queued')
      );
      const result = await service.spawnLease(rawLease, { spawn: jest.fn() }, config());
      expect(result).toMatchObject({ spawned: false, reason: 'LEASE_STATE_CHANGED' });
      expect(reaper.cleanupLease).not.toHaveBeenCalled();
      expect(pool.query).not.toHaveBeenCalled();
    });

    test('FR2 markLeaseRunning refuses a state change before spawn completion', async () => {
      const { service } = makeService();
      pool.query.mockResolvedValueOnce({ rows: [] });
      await expect(service.markLeaseRunning(
        { id: 'lease-1' },
        { containerId: 'c1', containerName: 'n1', volumeName: 'v1' },
        config()
      )).rejects.toThrow(/state changed/);
    });
  });
  describe('fg-40 task-aware pool admission', () => {
    test('claimTaskLease is disabled by default and fails closed with pool disabled', async () => {
      const { service } = makeService({ config: { workOrchestrationEnabled: false } });
      await expect(service.claimTaskLease({
        taskId: 'task-1', config: config(), env: {},
      })).rejects.toMatchObject({ code: 'WORK_ORCHESTRATION_DISABLED' });
      const { service: service2 } = makeService();
      const result = await service2.claimTaskLease({
        taskId: 'task-1', config: config({ workOrchestrationEnabled: true, enabled: false }),
        env: { WORK_ORCHESTRATION_ENABLED: 'true' },
      });
      expect(result).toBeNull();
    });

    test('claimTaskLease inserts a task-bound fresh lease through admission checks', async () => {
      const TASK_ID = '22222222-2222-4222-8222-222222222222';
      const { service, privacyService, leaseService } = makeService({
        config: { workOrchestrationEnabled: true, enabled: true, maxWorkers: 4, taskMaxParallelPerProject: 2 },
      });
      const taskRow = {
        id: TASK_ID, plan_id: 'plan-1', project_id: 5, ticket_id: 42,
        task_key: 't1', role: 'builder', runtime_role: 'worker',
        depends_on: '[]', write_scope: '["backend/src/**"]',
        acceptance_checks: '[]', base_branch: 'main', base_sha: 'abcdef1234567',
        branch: 'vibecode/ticket-42/1/t1', status: 'pending', attempts: 0,
        max_retries: 1, plan_status: 'approved', plan_version: 1,
        plan_checksum: 'a'.repeat(64), integration_branch: 'vibecode/ticket-42/integration',
      };
      const taskQueries = [];
      const client = {
        query: jest.fn(async (sql, params) => {
          taskQueries.push({ sql, params });
          if (sql.includes('FROM work_tasks t')) return { rows: [taskRow] };
          if (sql.includes('FROM work_tasks WHERE plan_id')) return { rows: [taskRow] };
          if (sql.includes('FROM harness_runs')) return { rows: [] };
          if (sql.includes('FROM pool_leases') && sql.includes('work_task_id IS NULL OR work_task_id')) return { rows: [] };
          if (sql.includes('FROM project_autonomy_policies')) return { rows: [] };
          if (sql.includes('SELECT COUNT(*)') && sql.includes('pool_leases')) return { rows: [{ count: 0 }] };
          if (sql.includes('provider_credentials')) {
            return {
              rows: [{
                project_owner_id: 7, model_id: 9, model: 'sonnet',
                provider_type: 'claude', base_url: null, credential_name: 'acme',
              }],
            };
          }
          if (sql.includes('INSERT INTO pool_leases')) {
            return {
              rows: [{
                id: params[0],
                project_id: 5, ticket_id: 42, work_task_id: TASK_ID,
                role: 'worker', state: 'queued', model_id: 9,
                provider: 'claude', model: 'sonnet', metadata: params[8],
              }],
            };
          }
          if (sql.includes('UPDATE work_tasks') && sql.includes('claim_lease_id')) {
            return { rows: [{ id: TASK_ID }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      pool.connect.mockResolvedValueOnce(client);
      const lease = await service.claimTaskLease({
        taskId: TASK_ID, planId: 'plan-1', ticketId: 42, projectId: 5,
        runtimeRole: 'worker',
        config: config({ workOrchestrationEnabled: true, enabled: true, maxWorkers: 4, taskMaxParallelPerProject: 2 }),
        env: { WORK_ORCHESTRATION_ENABLED: 'true' },
      });
      expect(lease).toMatchObject({ work_task_id: TASK_ID, state: 'queued', role: 'worker' });
      const insert = taskQueries.find(({ sql }) => sql.includes('INSERT INTO pool_leases'));
      expect(insert.sql).toContain('work_task_id');
      expect(insert.params[3]).toBe(TASK_ID);
      const metadata = JSON.parse(insert.params[8]);
      expect(metadata).toMatchObject({
        source: 'work-orchestrator',
        work_task_id: TASK_ID,
        task_branch: 'vibecode/ticket-42/1/t1',
        runtime_role: 'worker',
        write_scope: ['backend/src/**'],
      });
      expect(privacyService.assertProviderAllowed).toHaveBeenCalledWith(expect.objectContaining({
        projectId: 5, provider: 'claude',
      }));
      expect(leaseService.recordEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        eventType: 'lease.queued',
      }));
      const claimUpdate = taskQueries.find(({ sql }) => sql.includes('UPDATE work_tasks'));
      expect(claimUpdate.params).toEqual([TASK_ID, lease.id]);
      expect(taskQueries.some(({ sql }) => sql.includes("SET status = 'running'"))).toBe(true);
    });

    test('claimTaskLease respects the per-project cap across taskless and task leases', async () => {
      const TASK_ID = '22222222-2222-4222-8222-222222222222';
      const { service } = makeService({
        config: { workOrchestrationEnabled: true, enabled: true, maxWorkers: 4, taskMaxParallelPerProject: 2 },
      });
      const taskRow = {
        id: TASK_ID, plan_id: 'plan-1', project_id: 5, ticket_id: 42,
        task_key: 't1', role: 'builder', runtime_role: 'worker',
        depends_on: '[]', write_scope: '["backend/src/**"]',
        acceptance_checks: '[]', base_branch: 'main', base_sha: 'abcdef1234567',
        branch: 'vibecode/ticket-42/1/t1', status: 'pending', attempts: 0,
        max_retries: 1, plan_status: 'approved', plan_version: 1,
        plan_checksum: 'a'.repeat(64), integration_branch: 'vibecode/ticket-42/integration',
      };
      const claim = async ({ totalActive, taskActive }) => {
        const client = {
          query: jest.fn(async (sql) => {
            if (sql.includes('FROM work_tasks t')) return { rows: [taskRow] };
            if (sql.includes('FROM work_tasks WHERE plan_id')) return { rows: [taskRow] };
            if (sql.includes('FROM harness_runs')) return { rows: [] };
            if (sql.includes('FROM pool_leases') && sql.includes('work_task_id IS NULL OR work_task_id')) {
              return { rows: [] };
            }
            if (sql.includes('FROM project_autonomy_policies')) return { rows: [] };
            if (sql.includes('SELECT COUNT(*)') && sql.includes('pool_leases')
                && sql.includes('work_task_id IS NOT NULL')) {
              return { rows: [{ count: taskActive }] };
            }
            if (sql.includes('SELECT COUNT(*)') && sql.includes('pool_leases')
                && sql.includes('project_id = $1')) {
              return { rows: [{ count: totalActive }] };
            }
            if (sql.includes('SELECT COUNT(*)') && sql.includes('pool_leases')) {
              return { rows: [{ count: 0 }] };
            }
            if (sql.includes('provider_credentials')) {
              return {
                rows: [{
                  project_owner_id: 7, model_id: 9, model: 'sonnet',
                  provider_type: 'claude', base_url: null, credential_name: 'acme',
                }],
              };
            }
            if (sql.includes('INSERT INTO pool_leases')) {
              return { rows: [{ id: 'lease-1', project_id: 5, ticket_id: 42, work_task_id: TASK_ID, state: 'queued' }] };
            }
            if (sql.includes('UPDATE work_tasks') && sql.includes('claim_lease_id')) {
              return { rows: [{ id: TASK_ID }] };
            }
            return { rows: [] };
          }),
          release: jest.fn(),
        };
        pool.connect.mockResolvedValueOnce(client);
        return service.claimTaskLease({
          taskId: TASK_ID, planId: 'plan-1', ticketId: 42, projectId: 5,
          runtimeRole: 'worker',
          config: config({
            workOrchestrationEnabled: true, enabled: true, maxWorkers: 4,
            projectMaxWorkers: 1, taskMaxParallelPerProject: 2,
          }),
          env: { WORK_ORCHESTRATION_ENABLED: 'true' },
        });
      };

      // One taskless lease already occupies the project's only slot: the task
      // must be denied even though no task lease is active yet.
      const deniedByProjectCap = await claim({ totalActive: 1, taskActive: 0 });
      expect(deniedByProjectCap).toBeNull();

      // Total capacity free but the task-only concurrency cap is reached.
      const { service: capped } = makeService({
        config: { workOrchestrationEnabled: true, enabled: true, maxWorkers: 4, taskMaxParallelPerProject: 2 },
      });
      service.claimTaskLease = capped.claimTaskLease.bind(capped);
      const client = {
        query: jest.fn(async (sql) => {
          if (sql.includes('FROM work_tasks t')) return { rows: [taskRow] };
          if (sql.includes('FROM work_tasks WHERE plan_id')) return { rows: [taskRow] };
          if (sql.includes('FROM harness_runs')) return { rows: [] };
          if (sql.includes('FROM pool_leases') && sql.includes('work_task_id IS NULL OR work_task_id')) {
            return { rows: [] };
          }
          if (sql.includes('FROM project_autonomy_policies')) return { rows: [] };
          if (sql.includes('SELECT COUNT(*)') && sql.includes('pool_leases')
              && sql.includes('work_task_id IS NOT NULL')) {
            return { rows: [{ count: 2 }] };
          }
          if (sql.includes('SELECT COUNT(*)') && sql.includes('pool_leases')
              && sql.includes('project_id = $1')) {
            return { rows: [{ count: 2 }] };
          }
          if (sql.includes('SELECT COUNT(*)') && sql.includes('pool_leases')) {
            return { rows: [{ count: 0 }] };
          }
          if (sql.includes('provider_credentials')) {
            return {
              rows: [{
                project_owner_id: 7, model_id: 9, model: 'sonnet',
                provider_type: 'claude', base_url: null, credential_name: 'acme',
              }],
            };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      pool.connect.mockResolvedValueOnce(client);
      const deniedByTaskCap = await capped.claimTaskLease({
        taskId: TASK_ID, planId: 'plan-1', ticketId: 42, projectId: 5,
        runtimeRole: 'worker',
        config: config({
          workOrchestrationEnabled: true, enabled: true, maxWorkers: 4,
          projectMaxWorkers: 4, taskMaxParallelPerProject: 2,
        }),
        env: { WORK_ORCHESTRATION_ENABLED: 'true' },
      });
      expect(deniedByTaskCap).toBeNull();
    });

    test('claimTaskLease denies baseline/risky scope without human task approval and blocks overlapping active tasks', async () => {
      const TASK_ID = '22222222-2222-4222-8222-222222222222';
      const { service } = makeService({ config: { workOrchestrationEnabled: true } });
      const baseTask = {
        id: TASK_ID, plan_id: 'plan-1', project_id: 5, ticket_id: 42,
        task_key: 't1', role: 'builder', runtime_role: 'worker',
        depends_on: '[]', write_scope: '["backend/src/migrations/**"]',
        status: 'pending', attempts: 0, max_retries: 1,
        plan_status: 'approved', plan_version: 1,
      };
      let extraTask = null;
      const makeClient = (approvalRows = []) => ({
        query: jest.fn(async (sql) => {
          if (sql.includes('FROM work_tasks t')) return { rows: [baseTask] };
          if (sql.includes('FROM work_tasks WHERE plan_id')) {
            return { rows: [baseTask, ...(extraTask ? [extraTask] : [])] };
          }
          if (sql.includes('FROM project_autonomy_policies')) {
            return { rows: [{ additional_deny_paths: [] }] };
          }
          if (sql.includes('FROM work_task_approvals')) return { rows: approvalRows };
          return { rows: [] };
        }),
        release: jest.fn(),
      });
      pool.connect.mockResolvedValueOnce(makeClient([]));
      const denied = await service.claimTaskLease({
        taskId: TASK_ID, config: config({ workOrchestrationEnabled: true }),
        env: { WORK_ORCHESTRATION_ENABLED: 'true' },
      });
      expect(denied).toBeNull();

      pool.connect.mockResolvedValueOnce(makeClient([{ decision: 'approve' }]));
      extraTask = {
        ...baseTask, id: 'other', task_key: 't2', status: 'running',
        write_scope: '["backend/src/migrations/099.sql"]',
      };
      const overlap = await service.claimTaskLease({
        taskId: TASK_ID, config: config({ workOrchestrationEnabled: true }),
        env: { WORK_ORCHESTRATION_ENABLED: 'true' },
      });
      expect(overlap).toBeNull();
    });

    test('taskless claimEligible and claimLease exclude tickets with non-terminal work plans', async () => {
      const { service } = makeService();
      pool.query.mockResolvedValueOnce({ rows: [] });
      await service.listBacklogProjects(10);
      const backlogSql = pool.query.mock.calls[pool.query.mock.calls.length - 1][0];
      expect(backlogSql).toContain('FROM work_plans');
      expect(backlogSql).toContain("'pending_approval', 'approved', 'running', 'integrating'");

      const tx = {
        query: jest.fn(async (sql) => {
          if (sql.includes('FROM tickets')) {
            return { rows: [{ id: 42, project_id: 5, status: 'backlog', assigned_runtime_id: null, pr_url: null }] };
          }
          if (sql.includes('FROM work_plans')) return { rows: [{ '?column?': 1 }] };
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      pool.connect.mockResolvedValueOnce(tx);
      const lease = await service.claimLease({
        ticketId: 42, projectId: 5,
        model: { modelId: 9, providerType: 'claude', model: 'sonnet', baseUrl: null, projectOwnerId: 7, modelRef: 'acme/sonnet' },
      });
      expect(lease).toBeNull();
      expect(tx.query).toHaveBeenCalledWith(expect.stringContaining('FROM work_plans'), [42]);
    });

    test('spawnLease propagates workTaskId to task budget admission and task leases keep env allowlist', async () => {
      const { service, budgetService } = makeService({
        config: { workOrchestrationEnabled: true },
      });
      const TASK_ID = '22222222-2222-4222-8222-222222222222';
      const rawLease = {
        id: '44444444-4444-4444-8444-444444444444',
        project_id: 5, ticket_id: 42, work_task_id: TASK_ID,
        role: 'worker', state: 'queued', model_id: 9,
        provider: 'claude', model: 'sonnet',
        metadata: JSON.stringify({
          model_ref: 'acme/sonnet', project_owner_id: 7,
          task_role: 'builder', task_branch: 'vibecode/ticket-42/1/t1',
          write_scope: ['backend/src/**'], handoff_path: '/work-handoffs/1/1.json',
        }),
      };
      const provisioningLease = { ...rawLease, state: 'spawning', runtime_id: 71, workspace_key: `lease-${rawLease.id}` };
      jest.spyOn(service, 'provisionLeaseRuntime').mockResolvedValue({
        lease: provisioningLease,
        runtime: { id: 71, node_id: 51 },
        node: { id: 51 },
        token: RAW_TOKEN,
      });
      pool.query.mockResolvedValue({ rows: [{ ...provisioningLease, state: 'running' }] });
      const driver = {
        spawn: jest.fn().mockResolvedValue({ containerId: 'c1', containerName: 'n1', volumeName: 'v1' }),
      };
      const result = await service.spawnLease(rawLease, driver, config({ workOrchestrationEnabled: true }));
      expect(result.spawned).toBe(true);
      expect(budgetService.assertCanStart).toHaveBeenCalledWith(expect.objectContaining({
        workTaskId: TASK_ID,
      }));

      const { buildWorkerEnv } = require('../services/DockerPoolDriver');
      const env = buildWorkerEnv(
        { ...provisioningLease, metadata: JSON.parse(provisioningLease.metadata) },
        { token: RAW_TOKEN, runtimeId: 71, nodeId: 51, modelRef: 'acme/sonnet' },
        config()
      );
      expect(env).toContain('WORK_TASK_ID=' + TASK_ID);
      expect(env).toContain('WORK_TASK_BRANCH=vibecode/ticket-42/1/t1');
      expect(env).toContain('WORK_TASK_HANDOFF_PATH=/work-handoffs/1/1.json');
      expect(env.join('\n')).not.toContain('PROMPT');
      expect(env.join('\n')).not.toContain('GITHUB_TOKEN');
    });
  });

});
