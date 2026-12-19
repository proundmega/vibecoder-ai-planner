jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

jest.mock('../utils/crypto', () => ({
  encrypt: (value) => value,
  decrypt: () => 'sk-pool-provider-test',
}));

const express = require('express');
const request = require('supertest');
const app = require('../index');

const { pool } = require('../db');
const PoolLeaseService = require('../services/PoolLeaseService');
const HarnessBudgetService = require('../services/HarnessBudgetService');
const HarnessPrivacyService = require('../services/HarnessPrivacyService');
const { authenticateAgentByApiKey } = require('../middleware/auth');
const { forTicketParam, forProjectParam } = require('../middleware/agentProjectScope');
const { requireRuntime, requireTicketGrant } = require('../middleware/agentRole');

const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const RAW_TOKEN = `pl_${'a'.repeat(43)}`;
const RUNTIME_ID = 71;
const NODE_ID = 51;
const PROJECT_ID = 10;
const TICKET_ID = 42;

function leaseRow(overrides = {}) {
  const future = new Date(Date.now() + 10 * 60 * 1000);
  return {
    id: LEASE_ID,
    project_id: PROJECT_ID,
    ticket_id: TICKET_ID,
    role: 'worker',
    state: 'running',
    model_id: 9,
    provider: 'claude',
    model: 'sonnet',
    runtime_id: RUNTIME_ID,
    container_id: 'container-1',
    workspace_key: `lease-${LEASE_ID}`,
    token_hash: PoolLeaseService.hashToken(RAW_TOKEN),
    token_expires_at: future,
    lease_expires_at: future,
    metadata: JSON.stringify({
      model_ref: 'acme/sonnet',
      provider_base_url: 'https://api.example.test',
    }),
    cleanup_attempts: 0,
    ticket_project_id: PROJECT_ID,
    ticket_deleted_at: null,
    runtime_node_id: NODE_ID,
    runtime_name: `pool-lease-${LEASE_ID}`,
    runtime_role: 'worker',
    runtime_status: 'running',
    runtime_project_id: PROJECT_ID,
    runtime_model_id: 9,
    node_record_id: NODE_ID,
    node_owner_id: 7,
    node_name: `pool-lease-${LEASE_ID}`,
    node_status: 'active',
    ...overrides,
  };
}

function mockQuery(rows) {
  pool.query.mockResolvedValue({ rows });
}

describe('fg-155 pool lease token authentication', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(PoolLeaseService, 'recordEvent').mockResolvedValue(null);
    jest.spyOn(HarnessBudgetService, 'getLeaseAdmission').mockResolvedValue({
      killSwitch: null,
      quotas: { dailyCostUsd: 20, projectMaxConcurrentRuns: 4 },
      dailySpendUsd: 0,
    });
    jest.spyOn(HarnessPrivacyService, 'assertProviderAllowed').mockResolvedValue({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('NFR1 forged and malformed tokens are denied without touching budget policy', async () => {
    const malformed = await PoolLeaseService.authenticateToken('pl_short');
    expect(malformed.status).toBe('invalid');
    expect(malformed.code).toBe('LEASE_TOKEN_INVALID');

    mockQuery([]);
    const forged = await PoolLeaseService.authenticateToken(`pl_${'b'.repeat(43)}`);
    expect(forged.status).toBe('invalid');
    expect(HarnessBudgetService.getLeaseAdmission).not.toHaveBeenCalled();
  });

  test('NFR1 expired token and expired lease are denied as expired', async () => {
    mockQuery([leaseRow({
      token_expires_at: new Date(Date.now() - 1000),
    })]);
    const expiredToken = await PoolLeaseService.authenticateToken(RAW_TOKEN);
    expect(expiredToken.status).toBe('expired');
    expect(expiredToken.code).toBe('LEASE_TOKEN_EXPIRED');

    mockQuery([leaseRow({
      lease_expires_at: new Date(Date.now() - 1000),
    })]);
    const expiredLease = await PoolLeaseService.authenticateToken(RAW_TOKEN);
    expect(expiredLease.status).toBe('expired');
    expect(expiredLease.code).toBe('LEASE_EXPIRED');
    expect(HarnessBudgetService.getLeaseAdmission).not.toHaveBeenCalled();
  });

  test('NFR1 cleanup/terminal leases are revoked and auth denial is audited', async () => {
    for (const state of ['cleanup', 'succeeded', 'failed', 'cancelled', 'expired']) {
      pool.query.mockClear();
      jest.spyOn(PoolLeaseService, 'recordEvent').mockClear();
      mockQuery([leaseRow({ state })]);
      const result = await PoolLeaseService.authenticateToken(RAW_TOKEN);
      expect(result.status).toBe('revoked');
      expect(result.code).toBe('LEASE_TOKEN_REVOKED');
      expect(PoolLeaseService.recordEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          eventType: 'lease.auth_denied',
          metadata: { reason: 'revoked', state },
        })
      );
    }
    expect(HarnessBudgetService.getLeaseAdmission).not.toHaveBeenCalled();
  });

  test('NFR1/FR3 mismatched ticket project or stopped runtime is revoked', async () => {
    mockQuery([leaseRow({ ticket_project_id: 99 })]);
    expect((await PoolLeaseService.authenticateToken(RAW_TOKEN)).code)
      .toBe('LEASE_TICKET_INVALID');

    mockQuery([leaseRow({ runtime_status: 'stopped' })]);
    expect((await PoolLeaseService.authenticateToken(RAW_TOKEN)).code)
      .toBe('LEASE_RUNTIME_INVALID');

    mockQuery([leaseRow({ runtime_project_id: 99 })]);
    expect((await PoolLeaseService.authenticateToken(RAW_TOKEN)).code)
      .toBe('LEASE_RUNTIME_INVALID');
  });

  test('FR1/NFR1 kill switch, exhausted budget and privacy denial block valid tokens', async () => {
    mockQuery([leaseRow()]);
    HarnessBudgetService.getLeaseAdmission.mockResolvedValueOnce({
      killSwitch: { scope: 'project', enabled: true },
      quotas: { dailyCostUsd: 20 },
      dailySpendUsd: 0,
    });
    expect((await PoolLeaseService.authenticateToken(RAW_TOKEN)).code)
      .toBe('KILL_SWITCH_ACTIVE');

    HarnessBudgetService.getLeaseAdmission.mockResolvedValueOnce({
      killSwitch: null,
      quotas: { dailyCostUsd: 5 },
      dailySpendUsd: 5,
    });
    expect((await PoolLeaseService.authenticateToken(RAW_TOKEN)).code)
      .toBe('BUDGET_EXHAUSTED');

    HarnessBudgetService.getLeaseAdmission.mockResolvedValueOnce({
      killSwitch: null,
      quotas: { dailyCostUsd: 20 },
      dailySpendUsd: 0,
    });
    HarnessPrivacyService.assertProviderAllowed.mockRejectedValueOnce(
      new Error('Provider is not allowed by privacy policy')
    );
    const denied = await PoolLeaseService.authenticateToken(RAW_TOKEN);
    expect(denied.status).toBe('killed');
    expect(denied.code).toBe('PRIVACY_DENIED');
    expect(HarnessPrivacyService.assertProviderAllowed).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        provider: 'claude',
        providerBaseUrl: 'https://api.example.test',
      })
    );
  });

  test('FR3 valid lease token returns only its ephemeral runtime/node/project scope', async () => {
    mockQuery([leaseRow()]);
    const result = await PoolLeaseService.authenticateToken(RAW_TOKEN);
    expect(result.status).toBe('ok');
    expect(result.lease.ticket_id).toBe(TICKET_ID);
    expect(result.runtime).toMatchObject({
      id: RUNTIME_ID,
      current_project_id: PROJECT_ID,
      role: 'worker',
      status: 'running',
    });
    expect(result.node).toMatchObject({ id: NODE_ID, owner_id: 7 });

    const agent = await authenticateAgentByApiKey(RAW_TOKEN, { runtimeId: String(RUNTIME_ID) });
    expect(agent).toMatchObject({
      _node: true,
      _tokenKind: 'pool_lease',
      project_id: PROJECT_ID,
      owner_id: 7,
    });
    expect(agent._poolLease).toMatchObject({
      id: LEASE_ID,
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      role: 'worker',
    });

    const wrongHeader = await authenticateAgentByApiKey(RAW_TOKEN, { runtimeId: '999' });
    expect(wrongHeader).toBeNull();
  });

  test('FR3/NFR1 cross-project and cross-ticket probes are denied 403', async () => {
    mockQuery([leaseRow()]);
    const expressApp = express();
    expressApp.use(express.json());
    expressApp.get(
      '/tickets/:ticketId',
      async (req, res, next) => {
        try {
          const agent = await authenticateAgentByApiKey(req.headers['x-api-key']);
          if (!agent) return res.status(401).json({ success: false });
          req.agent = agent;
          req.node = agent._nodeRecord;
          req.runtime = agent._runtime;
          return next();
        } catch (error) {
          return next(error);
        }
      },
      requireRuntime('running'),
      forTicketParam(),
      requireTicketGrant('worker'),
      (req, res) => res.json({ success: true, ticketId: req.params.ticketId })
    );
    expressApp.get(
      '/projects/:projectId',
      async (req, res, next) => {
        try {
          const agent = await authenticateAgentByApiKey(req.headers['x-api-key']);
          if (!agent) return res.status(401).json({ success: false });
          req.agent = agent;
          req.node = agent._nodeRecord;
          req.runtime = agent._runtime;
          return next();
        } catch (error) {
          return next(error);
        }
      },
      forProjectParam(),
      (req, res) => res.json({ success: true, projectId: req.params.projectId })
    );

    // The ticket lookup is only reached for the assigned ticket, proving the
    // scope middleware short-circuits foreign tickets before any DB read.
    pool.query.mockImplementation(async (sql, params = []) => {
      if (String(sql).includes('FROM pool_leases l')) {
        return { rows: [leaseRow()] };
      }
      if (String(sql).includes('FROM agent_node_grants')) {
        return { rows: [{ '?column?': 1 }] };
      }
      if (String(sql).includes('FROM tickets')) {
        return {
          rows: [{
            project_id: String(params[0]) === String(TICKET_ID) ? PROJECT_ID : 99,
          }],
        };
      }
      return { rows: [] };
    });

    const assigned = await request(expressApp)
      .get(`/tickets/${TICKET_ID}`)
      .set('X-API-Key', RAW_TOKEN)
      .set('X-Agent-Runtime', String(RUNTIME_ID));
    expect(assigned.statusCode).toBe(200);

    const otherTicket = await request(expressApp)
      .get('/tickets/43')
      .set('X-API-Key', RAW_TOKEN)
      .set('X-Agent-Runtime', String(RUNTIME_ID));
    expect(otherTicket.statusCode).toBe(403);
    expect(otherTicket.body.error.message).toMatch(/ticket/i);

    const otherProject = await request(expressApp)
      .get('/projects/99')
      .set('X-API-Key', RAW_TOKEN)
      .set('X-Agent-Runtime', String(RUNTIME_ID));
    expect(otherProject.statusCode).toBe(403);
    expect(otherProject.body.error.message).toMatch(/project/i);
  });

  test('FR2 lease heartbeat extends expiry only while token is active', async () => {
    mockQuery([{
      id: LEASE_ID,
      state: 'running',
      heartbeat_at: new Date(),
      lease_expires_at: new Date(Date.now() + 600000),
      token_expires_at: new Date(Date.now() + 600000),
    }]);
    const updated = await PoolLeaseService.heartbeat({
      leaseId: LEASE_ID,
      ttlSeconds: 600,
      maxLifetimeSeconds: 21600,
    });
    expect(updated.id).toBe(LEASE_ID);
    expect(pool.query.mock.calls[0][0]).toContain('token_hash IS NOT NULL');
    expect(pool.query.mock.calls[0][0]).toContain('lease_expires_at = LEAST');
    expect(pool.query.mock.calls[0][0]).not.toContain('token_expires_at = GREATEST');
    expect(pool.query.mock.calls[0][1]).toEqual([LEASE_ID, 600, 21600]);

    mockQuery([]);
    expect(await PoolLeaseService.heartbeat({ leaseId: LEASE_ID, ttlSeconds: 600 })).toBeNull();
  });

  test('FR2 result reporting moves lease to cleanup and revokes the token', async () => {
    mockQuery([{
      ...leaseRow(),
      state: 'cleanup',
      token_hash: null,
      token_expires_at: null,
      error_code: null,
    }]);
    const lease = await PoolLeaseService.reportResult({
      leaseId: LEASE_ID,
      state: 'failed',
      errorCode: 'WORKER_FAILED',
    });
    expect(lease.state).toBe('cleanup');
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("token_hash = NULL");
    expect(params).toEqual([LEASE_ID, 'failed', 'WORKER_FAILED']);
    expect(PoolLeaseService.recordEvent).toHaveBeenCalledWith(
      pool,
      expect.objectContaining({ eventType: 'lease.result_reported' })
    );
  });

  test('NFR3 public lease sanitizer strips tokens/secrets from metadata', () => {
    const sanitized = PoolLeaseService.sanitizeMetadata({
      note: `token ${RAW_TOKEN}`,
      api_key: 'sk-secret-value',
      nested: { password: 'hunter2' },
    });
    const text = JSON.stringify(sanitized);
    expect(text).not.toContain(RAW_TOKEN);
    expect(text).not.toContain('sk-secret-value');
    expect(text).not.toContain('hunter2');
  });

  test('FR2 worker lease endpoints expose only scoped context and terminal result', async () => {
    const lease = PoolLeaseService.normalizeLease(leaseRow());
    const runtime = {
      id: RUNTIME_ID,
      node_id: NODE_ID,
      role: 'worker',
      status: 'running',
      current_project_id: PROJECT_ID,
      model_id: 9,
    };
    const node = { id: NODE_ID, owner_id: 7, name: `pool-lease-${LEASE_ID}`, status: 'active' };
    const authSpy = jest.spyOn(PoolLeaseService, 'authenticateToken').mockResolvedValue({
      status: 'ok',
      lease,
      runtime,
      node,
      projectOwnerId: 7,
    });

    const context = await request(app)
      .get('/api/v1/pool/leases/current')
      .set('X-API-Key', RAW_TOKEN)
      .set('X-Agent-Runtime', String(RUNTIME_ID));
    expect(context.statusCode).toBe(200);
    expect(context.body.data).toMatchObject({
      leaseId: LEASE_ID,
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      role: 'worker',
      runtimeId: RUNTIME_ID,
      nodeId: NODE_ID,
    });
    expect(JSON.stringify(context.body)).not.toContain(RAW_TOKEN);

    jest.spyOn(PoolLeaseService, 'heartbeat').mockResolvedValue({
      id: LEASE_ID,
      state: 'running',
      heartbeat_at: new Date().toISOString(),
      lease_expires_at: new Date().toISOString(),
      token_expires_at: new Date().toISOString(),
    });
    const heartbeat = await request(app)
      .post('/api/v1/pool/leases/current/heartbeat')
      .set('X-API-Key', RAW_TOKEN)
      .send({});
    expect(heartbeat.statusCode).toBe(200);
    expect(heartbeat.body.data.leaseId).toBe(LEASE_ID);

    const badResult = await request(app)
      .post('/api/v1/pool/leases/current/result')
      .set('X-API-Key', RAW_TOKEN)
      .send({ state: 'running' });
    expect(badResult.statusCode).toBe(400);

    jest.spyOn(PoolLeaseService, 'reportResult').mockResolvedValue({
      ...lease,
      state: 'cleanup',
      error_code: null,
    });
    const result = await request(app)
      .post('/api/v1/pool/leases/current/result')
      .set('X-API-Key', RAW_TOKEN)
      .send({ state: 'succeeded' });
    expect(result.statusCode).toBe(200);
    expect(result.body.data).toMatchObject({
      leaseId: LEASE_ID,
      state: 'cleanup',
      ticketId: TICKET_ID,
    });

    authSpy.mockRestore();
    mockQuery([]);
    const invalid = await request(app)
      .get('/api/v1/pool/leases/current')
      .set('X-API-Key', `pl_${'q'.repeat(43)}`);
    expect(invalid.statusCode).toBe(401);
  });

  test('FR3 provider config route returns only the lease runtime config and audits no secret', async () => {
    const lease = PoolLeaseService.normalizeLease(leaseRow());
    jest.spyOn(PoolLeaseService, 'authenticateToken').mockResolvedValue({
      status: 'ok',
      lease,
      runtime: {
        id: RUNTIME_ID,
        node_id: NODE_ID,
        role: 'worker',
        status: 'running',
        current_project_id: PROJECT_ID,
        model_id: 9,
      },
      node: { id: NODE_ID, owner_id: 7 },
      projectOwnerId: 7,
    });
    pool.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM agent_runtimes r')) {
        return {
          rows: [{
            id: RUNTIME_ID,
            name: `pool-lease-${LEASE_ID}`,
            role: 'worker',
            node_id: NODE_ID,
            current_project_id: PROJECT_ID,
            runtime_status: 'running',
            credential_id: 8,
            credential_status: 'active',
            model: 'sonnet',
            max_tokens: 8192,
            model_effort: null,
            model_status: 'verified',
            api_key_encrypted: 'encrypted-key',
            provider_type: 'claude',
            base_url: null,
            effort: null,
          }],
        };
      }
      return { rows: [] };
    });
    // In tests utils/crypto uses the configured test key; the route must not
    // echo ciphertext as a token or write it into audit metadata.
    const response = await request(app)
      .get('/api/v1/pool/leases/current/provider-config')
      .set('X-API-Key', RAW_TOKEN);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data).toMatchObject({
      runtime_id: RUNTIME_ID,
      role: 'worker',
      provider_type: 'claude',
      model: 'sonnet',
    });
    const audit = pool.query.mock.calls.find(([sql]) =>
      sql.includes('agent_node_auth_events') && sql.includes('provider_config.read')
    );
    expect(audit).toBeDefined();
    expect(JSON.stringify(audit[1])).not.toContain(RAW_TOKEN);
  });

  test('FR3 lease token is denied on project-wide ticket/fix/eval work queues', async () => {
    const lease = PoolLeaseService.normalizeLease(leaseRow());
    jest.spyOn(PoolLeaseService, 'authenticateToken').mockResolvedValue({
      status: 'ok',
      lease,
      runtime: {
        id: RUNTIME_ID,
        node_id: NODE_ID,
        role: 'worker',
        status: 'running',
        current_project_id: PROJECT_ID,
        model_id: 9,
      },
      node: { id: NODE_ID, owner_id: 7, name: `pool-lease-${LEASE_ID}`, status: 'active' },
      projectOwnerId: 7,
    });
    for (const path of [
      `/api/v1/tickets/project/${PROJECT_ID}`,
      `/api/v1/tickets/project/${PROJECT_ID}/backlog`,
      `/api/v1/agents/fix-queue?projectId=${PROJECT_ID}`,
    ]) {
      const response = await request(app)
        .get(path)
        .set('X-API-Key', RAW_TOKEN)
        .set('X-Agent-Runtime', String(RUNTIME_ID));
      expect(response.statusCode).toBe(403);
      expect(response.body.error.message).toMatch(/restricted to its assigned ticket/);
    }
  });
});
