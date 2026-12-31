jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
  },
}));

const { pool } = require('../db');
const FleetHealthService = require('../services/FleetHealthService');

const NOW = Date.now();
const minutesAgo = (minutes) => new Date(NOW - minutes * 60 * 1000);

function fixtureRows() {
  return {
    nodes: [
      {
        id: 1, owner_id: 7, name: 'node-stale', hostname: 'box-1', status: 'active',
        last_seen_at: minutesAgo(30), created_at: minutesAgo(100),
      },
      {
        id: 2, owner_id: 7, name: 'node-ok', hostname: 'box-2', status: 'active',
        last_seen_at: minutesAgo(1), created_at: minutesAgo(100),
      },
      {
        id: 3, owner_id: 7, name: 'node-never', hostname: 'box-3', status: 'active',
        last_seen_at: null, created_at: minutesAgo(100),
      },
    ],
    runtimes: [
      {
        id: 11, node_id: 1, node_name: 'node-stale', name: 'worker-1', role: 'worker',
        model_id: 21, status: 'running', current_project_id: null,
        last_seen_at: minutesAgo(30), created_at: minutesAgo(100),
        model: 'gpt-x', model_status: 'verified', credential_name: 'acme',
        provider_type: 'openai',
      },
      {
        id: 12, node_id: 2, node_name: 'node-ok', name: 'reviewer-1', role: 'reviewer',
        model_id: 22, status: 'running', current_project_id: null,
        last_seen_at: minutesAgo(1), created_at: minutesAgo(100),
        model: 'gpt-y', model_status: 'verified', credential_name: 'acme',
        provider_type: 'openai',
      },
    ],
    failures: [
      { runtime_id: 11, failed_runs: 3, last_failure_at: minutesAgo(5), last_error: 'boom token=sk-abcdefghijklmnopqrstuvwxyz123456' },
      { runtime_id: 12, failed_runs: 1, last_failure_at: minutesAgo(20), last_error: 'minor' },
    ],
    models: [
      {
        id: 21, credential_id: 31, credential_name: 'acme', provider_type: 'openai',
        project_id: null, owner_id: 7, model: 'gpt-x', status: 'unverified',
        last_verified_at: null,
        last_verify_error: '401 invalid key sk-abcdefghijklmnopqrstuvwxyz123456',
        updated_at: minutesAgo(10),
      },
      {
        id: 23, credential_id: 31, credential_name: 'acme', provider_type: 'openai',
        project_id: null, owner_id: 7, model: 'gpt-unused', status: 'unverified',
        last_verified_at: null, last_verify_error: '403 forbidden',
        updated_at: minutesAgo(15),
      },
    ],
  };
}

function mockPool(overrides = {}) {
  const data = { ...fixtureRows(), ...overrides };
  pool.query.mockImplementation(async (sql) => {
    const text = String(sql);
    if (text.includes('FROM agent_nodes n')) return { rows: data.nodes };
    if (text.includes('FROM agent_runtimes r')) return { rows: data.runtimes };
    if (text.includes('FROM harness_runs')) return { rows: data.failures };
    if (text.includes('FROM provider_models pm')) return { rows: data.models };
    return { rows: [] };
  });
}

describe('FleetHealthService (fg-54 D13 / fg-179 FR1, FR2, NFR1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.FLEET_NODE_DOWN_MINUTES;
    delete process.env.FLEET_CRASH_LOOP_THRESHOLD;
    delete process.env.FLEET_CRASH_LOOP_WINDOW_MINUTES;
    mockPool();
  });

  it('derives node-down, runtime crash-loop and model verification alerts with bounded queries', async () => {
    const health = await FleetHealthService.getHealth({
      scope: { projectId: 5, userId: 7, allProjects: false },
    });

    expect(health.summary).toMatchObject({
      status: 'critical',
      nodesTotal: 3,
      nodesDown: 2,
      runtimesTotal: 2,
      runtimesCrashLoop: 1,
      modelsUnverified: 2,
      alertsCritical: 3,
      alertsWarning: 2,
    });
    const kinds = health.alerts.map((alert) => `${alert.kind}:${alert.severity}`);
    expect(kinds).toEqual(expect.arrayContaining([
      'node_down:critical',
      'node_down:warning',
      'runtime_crash_loop:critical',
      'model_verification_failure:critical',
      'model_verification_failure:warning',
    ]));

    const staleNode = health.nodes.find((node) => node.id === 1);
    expect(staleNode).toMatchObject({ down: true, staleMinutes: 30 });
    expect(health.nodes.find((node) => node.id === 3)).toMatchObject({
      down: true,
      lastSeenAt: null,
    });
    expect(health.runtimes.find((runtime) => runtime.id === 11)).toMatchObject({
      failedRuns: 3,
      crashLoop: true,
    });

    const usedModel = health.models.find((model) => model.id === 21);
    expect(usedModel).toMatchObject({
      usedByActiveRuntime: true,
      runtimeIds: [11],
      nodeIds: [1],
    });
    const alert = health.alerts.find((item) => item.id === 'runtime_crash_loop:11');
    expect(alert).toMatchObject({
      nodeId: 1, runtimeId: 11, value: 3, threshold: 3,
    });
    expect(JSON.stringify(health)).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(JSON.stringify(health)).toContain('[REDACTED]');

    const sqlCalls = pool.query.mock.calls.map((call) => call[0]);
    expect(sqlCalls.every((sql) => /LIMIT \$/.test(sql))).toBe(true);
    const failureCall = pool.query.mock.calls.find((call) =>
      String(call[0]).includes('FROM harness_runs'));
    expect(failureCall[0]).toContain('r.runtime_id = ANY($1::bigint[])');
    expect(failureCall[0]).toContain('JOIN tickets t ON t.id = r.ticket_id');
    expect(failureCall[0]).toContain('COALESCE(r.project_id, t.project_id) = $4');
    expect(failureCall[1]).toEqual([[11, 12], 60, 2, 5]);
    expect(sqlCalls.find((sql) => sql.includes('FROM agent_nodes n'))).toContain(
      'n.status <> \'revoked\''
    );
  });

  it('restricts shared-project runtimes to the pinned project and scopes failed runs per tenant', async () => {
    await FleetHealthService.getHealth({
      scope: { projectId: 5, userId: 7, allProjects: false },
    });
    const projectRuntimeCall = pool.query.mock.calls.find((call) =>
      String(call[0]).includes('FROM agent_runtimes r'));
    expect(projectRuntimeCall[0]).toContain('r.current_project_id = $3');
    expect(projectRuntimeCall[0]).not.toContain('r.current_project_id IS NULL');
    expect(projectRuntimeCall[1][2]).toBe(5);

    jest.clearAllMocks();
    mockPool();
    await FleetHealthService.getHealth({
      scope: { userId: 7, allProjects: false },
    });
    const userFailureCall = pool.query.mock.calls.find((call) =>
      String(call[0]).includes('FROM harness_runs r'));
    expect(userFailureCall[0]).toContain('COALESCE(r.project_id, t.project_id)');
    expect(userFailureCall[0]).toContain('project_memberships');
    expect(userFailureCall[1][3]).toBe(7);

    jest.clearAllMocks();
    mockPool();
    await FleetHealthService.getHealth({
      scope: { userId: 1, allProjects: true },
    });
    const globalFailureCall = pool.query.mock.calls.find((call) =>
      String(call[0]).includes('FROM harness_runs r'));
    expect(globalFailureCall[0]).not.toContain('project_memberships');
    expect(globalFailureCall[0]).not.toContain('COALESCE(r.project_id, t.project_id) = $');
    expect(globalFailureCall[0]).not.toContain('AND FALSE');
  });

  it('returns healthy with empty collections when no fleet data is visible', async () => {
    mockPool({ nodes: [], runtimes: [], failures: [], models: [] });
    const health = await FleetHealthService.getHealth({
      scope: { userId: 7, allProjects: false },
    });
    expect(health.summary.status).toBe('healthy');
    expect(health.alerts).toEqual([]);
    expect(health.nodes).toEqual([]);
    expect(health.runtimes).toEqual([]);
    expect(health.models).toEqual([]);
  });

  it('filters alerts by severity, kind, node, runtime and limit', async () => {
    const scope = { projectId: 5, userId: 7, allProjects: false };
    const critical = await FleetHealthService.getHealth({
      scope, filters: { severity: 'critical', limit: 1 },
    });
    expect(critical.alerts).toHaveLength(1);
    expect(critical.alerts[0].severity).toBe('critical');
    expect(critical.summary.alertsTruncated).toBe(true);
    expect(critical.summary.alertsTotal).toBe(5);

    const crashLoops = await FleetHealthService.getHealth({
      scope, filters: { kind: 'runtime_crash_loop', runtimeId: 11 },
    });
    expect(crashLoops.alerts.map((item) => item.id)).toEqual(['runtime_crash_loop:11']);

    const byNode = await FleetHealthService.getHealth({
      scope, filters: { nodeId: 3 },
    });
    expect(byNode.alerts.map((item) => item.id)).toEqual(['node_down:3']);
  });

  it('caps visible nodes/runtimes/models and reports truncation', async () => {
    jest.spyOn(FleetHealthService, 'thresholds').mockReturnValue({
      nodeDownMinutes: 10,
      crashLoopThreshold: 3,
      crashLoopWindowMinutes: 60,
      maxNodes: 1,
      maxRuntimes: 1,
      maxModels: 1,
      maxAlerts: 200,
    });
    const health = await FleetHealthService.getHealth({
      scope: { projectId: 5, userId: 7, allProjects: false },
    });
    expect(health.summary.truncated).toBe(true);
    expect(health.nodes).toHaveLength(1);
    expect(health.scope).toEqual({ projectId: 5, global: false });
  });

  it('scopes non-super users and supports global super-admin scope', async () => {
    await FleetHealthService.getHealth({
      scope: { userId: 7, allProjects: false },
    });
    const nodeSql = pool.query.mock.calls.find((call) =>
      String(call[0]).includes('FROM agent_nodes n'))[0];
    expect(nodeSql).toContain('n.owner_id = $2');
    expect(nodeSql).toContain('project_memberships');

    jest.clearAllMocks();
    mockPool();
    const global = await FleetHealthService.getHealth({
      scope: { userId: 1, allProjects: true },
    });
    expect(global.scope).toEqual({ projectId: null, global: true });
    const globalNodeSql = pool.query.mock.calls.find((call) =>
      String(call[0]).includes('FROM agent_nodes n'))[0];
    expect(globalNodeSql).not.toContain('n.owner_id = $2');
  });

  it('rejects an unscoped request', async () => {
    await expect(FleetHealthService.getHealth({ scope: {} }))
      .rejects.toThrow('fleet health scope is required');
    await expect(FleetHealthService.getHealth({
      scope: { userId: 7, allProjects: false },
      filters: { limit: 0 },
    })).rejects.toThrow('limit must be a positive integer');
  });

  it('honors valid env thresholds and falls back to defaults for invalid or out-of-range values', () => {
    process.env.FLEET_NODE_DOWN_MINUTES = '25';
    process.env.FLEET_CRASH_LOOP_THRESHOLD = '5';
    process.env.FLEET_CRASH_LOOP_WINDOW_MINUTES = '90';
    expect(FleetHealthService.thresholds()).toMatchObject({
      nodeDownMinutes: 25,
      crashLoopThreshold: 5,
      crashLoopWindowMinutes: 90,
    });
    process.env.FLEET_NODE_DOWN_MINUTES = 'not-a-number';
    process.env.FLEET_CRASH_LOOP_THRESHOLD = '999';
    process.env.FLEET_CRASH_LOOP_WINDOW_MINUTES = '0';
    expect(FleetHealthService.thresholds()).toMatchObject({
      nodeDownMinutes: 10,
      crashLoopThreshold: 3,
      crashLoopWindowMinutes: 60,
    });
    process.env.FLEET_NODE_DOWN_MINUTES = '';
    process.env.FLEET_CRASH_LOOP_THRESHOLD = '5.5';
    process.env.FLEET_CRASH_LOOP_WINDOW_MINUTES = '-5';
    expect(FleetHealthService.thresholds()).toMatchObject({
      nodeDownMinutes: 10,
      crashLoopThreshold: 3,
      crashLoopWindowMinutes: 60,
    });
  });
});
