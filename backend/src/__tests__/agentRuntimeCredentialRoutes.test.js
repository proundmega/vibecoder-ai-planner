jest.mock('../utils/crypto', () => ({ decrypt: () => 'sk-test', encrypt: (v) => v }));
jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn().mockResolvedValue({
      query: jest.fn().mockResolvedValue({ rows: [] }),
      release: jest.fn(),
    }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));
jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
}));
jest.mock('../services/TicketService', () => ({
  pickUpTicket: jest.fn(),
  releaseTicket: jest.fn(),
}));
jest.mock('jsonwebtoken', () => ({
  verify: jest.fn().mockReturnValue({ userId: '7', role: 'project_admin' }),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

const request = require('supertest');
const app = require('../index');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const AgentRuntimeCredentialService = require('../services/AgentRuntimeCredentialService');
const TicketService = require('../services/TicketService');

const NODE_TOKEN = `at_${'n'.repeat(43)}`;
const RUNTIME_TOKEN = `rt_${'r'.repeat(43)}`;

function runtimeAuthOk(overrides = {}) {
  return {
    status: 'ok',
    credential: { id: 70, runtime_id: 3, expires_at: new Date(Date.now() + 60_000) },
    runtime: {
      id: 3,
      node_id: 12,
      name: 'workers-1',
      role: 'worker',
      status: 'running',
      current_project_id: 5,
      ...(overrides.runtime || {}),
    },
    node: { id: 12, owner_id: 7, status: 'active', ...(overrides.node || {}) },
  };
}

function nodeAuthOk() {
  return { status: 'ok', node: { id: 12, owner_id: 7, status: 'active' } };
}

function authEvents() {
  return pool.query.mock.calls.filter(([sql]) => String(sql).includes('agent_node_auth_events'));
}

function expectRuntimeAudit(eventType) {
  const found = authEvents().some(([, params]) =>
    Array.isArray(params) && params[2] === eventType
  );
  expect(found).toBe(true);
}

function mockPickupTicketProject(projectId = 5, grant = true) {
  pool.query.mockImplementation((sql) => {
    if (sql.includes('SELECT project_id FROM tickets')) {
      return Promise.resolve({ rows: [{ project_id: projectId }] });
    }
    if (sql.includes('FROM agent_node_grants')) {
      return Promise.resolve({ rows: grant ? [{ id: 1 }] : [] });
    }
    return Promise.resolve({ rows: [] });
  });
}

// Covers fg-177 FR1, FR2, FR3, FR4, FR5, FR6, NFR1, NFR2, NFR3, NFR4.
describe('runtime credential routes and enforcement (fg-177 FR1-FR5, NFR1-NFR4)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(AgentNodeService, 'authenticateAccessToken').mockResolvedValue(nodeAuthOk());
    delete process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE;
    pool.query.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    delete process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE;
  });

  it('issues and revokes runtime credentials through node-authenticated control routes', async () => {
    const issued = {
      id: 70,
      runtime_id: 3,
      token: RUNTIME_TOKEN,
      token_prefix: 'rt_rrrrrrrrrr',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      rotated: false,
    };
    const issue = jest.spyOn(AgentRuntimeCredentialService, 'issueForRuntime').mockResolvedValue(issued);
    const revoke = jest.spyOn(AgentRuntimeCredentialService, 'revokeForRuntime').mockResolvedValue({
      runtime_id: 3, revoked: 1,
    });

    const created = await request(app)
      .post('/api/v1/agent-nodes/12/runtimes/3/credential')
      .set('X-API-Key', NODE_TOKEN)
      .send({});
    expect(created.statusCode).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    expect(created.body.data.token).toBe(RUNTIME_TOKEN);
    expect(issue).toHaveBeenCalledWith(12, '3', expect.objectContaining({ ip: expect.anything() }));

    const removed = await request(app)
      .delete('/api/v1/agent-nodes/12/runtimes/3/credential')
      .set('X-API-Key', NODE_TOKEN);
    expect(removed.statusCode).toBe(200);
    expect(removed.body.data).toEqual({ runtime_id: 3, revoked: 1 });
    expect(revoke).toHaveBeenCalledWith(12, '3', expect.objectContaining({ ip: expect.anything() }));
  });

  it('binds credential issuance/revocation to the node id in the path', async () => {
    const issue = jest.spyOn(AgentRuntimeCredentialService, 'issueForRuntime');
    const revoke = jest.spyOn(AgentRuntimeCredentialService, 'revokeForRuntime');

    const foreignIssue = await request(app)
      .post('/api/v1/agent-nodes/99/runtimes/3/credential')
      .set('X-API-Key', NODE_TOKEN);
    expect(foreignIssue.statusCode).toBe(404);
    expect(issue).not.toHaveBeenCalled();

    const foreignRevoke = await request(app)
      .delete('/api/v1/agent-nodes/99/runtimes/3/credential')
      .set('X-API-Key', NODE_TOKEN);
    expect(foreignRevoke.statusCode).toBe(404);
    expect(revoke).not.toHaveBeenCalled();
  });

  it('authenticates a runtime-scoped route from the runtime credential without a header', async () => {
    jest.spyOn(AgentRuntimeCredentialService, 'authenticate').mockResolvedValue(runtimeAuthOk());
    mockPickupTicketProject(5);
    TicketService.pickUpTicket.mockResolvedValue({
      id: 1, title: 't', status: 'in_progress', assigned_runtime_id: 3,
    });

    const res = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', RUNTIME_TOKEN);

    expect(res.statusCode).toBe(200);
    expect(TicketService.pickUpTicket).toHaveBeenCalledWith(
      '1',
      expect.objectContaining({ runtimeId: 3 })
    );
  });

  it('rejects a runtime credential that names another runtime via X-Agent-Runtime', async () => {
    jest.spyOn(AgentRuntimeCredentialService, 'authenticate').mockResolvedValue(runtimeAuthOk());

    const res = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', RUNTIME_TOKEN)
      .set('X-Agent-Runtime', '4');

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('RUNTIME_MISMATCH');
    expect(TicketService.pickUpTicket).not.toHaveBeenCalled();
    expectRuntimeAudit('auth.runtime_mismatch');
  });

  it('audits a malformed rt_ shaped credential as an invalid runtime credential', async () => {
    const res = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', 'rt_short');
    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expectRuntimeAudit('auth.runtime_credential_invalid');
    expect(TicketService.pickUpTicket).not.toHaveBeenCalled();
  });

  it('rejects forged, expired and revoked runtime credentials', async () => {
    const auth = jest.spyOn(AgentRuntimeCredentialService, 'authenticate');

    auth.mockResolvedValueOnce({ status: 'invalid', code: 'RUNTIME_CREDENTIAL_INVALID' });
    const forged = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', `rt_${'x'.repeat(43)}`);
    expect(forged.statusCode).toBe(401);
    expect(forged.body.error.code).toBe('UNAUTHORIZED');

    auth.mockResolvedValueOnce({ status: 'expired', code: 'RUNTIME_CREDENTIAL_EXPIRED' });
    const expired = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', RUNTIME_TOKEN);
    expect(expired.statusCode).toBe(401);
    expect(expired.body.error.code).toBe('RUNTIME_CREDENTIAL_EXPIRED');

    auth.mockResolvedValueOnce({ status: 'revoked', code: 'RUNTIME_CREDENTIAL_REVOKED' });
    const revoked = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', RUNTIME_TOKEN);
    expect(revoked.statusCode).toBe(401);
    expect(revoked.body.error.code).toBe('RUNTIME_CREDENTIAL_REVOKED');
    expect(TicketService.pickUpTicket).not.toHaveBeenCalled();
  });

  it('rejects cross-project access even with a valid runtime credential', async () => {
    jest.spyOn(AgentRuntimeCredentialService, 'authenticate').mockResolvedValue(runtimeAuthOk());
    mockPickupTicketProject(9);

    const res = await request(app)
      .get('/api/v1/tickets/1')
      .set('X-API-Key', RUNTIME_TOKEN);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects a runtime credential on provider-config for another runtime on the same node', async () => {
    jest.spyOn(AgentRuntimeCredentialService, 'authenticate').mockResolvedValue(runtimeAuthOk());

    const res = await request(app)
      .get('/api/v1/agent-nodes/12/runtimes/4/provider-config')
      .set('X-API-Key', RUNTIME_TOKEN);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('RUNTIME_MISMATCH');
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('FROM agent_runtimes r'))).toBe(false);
    expectRuntimeAudit('auth.runtime_mismatch');
  });

  it('returns provider config to the runtime credential matching the path after the node binding', async () => {
    jest.spyOn(AgentRuntimeCredentialService, 'authenticate').mockResolvedValue(runtimeAuthOk());
    const row = {
      id: 3,
      name: 'workers-1',
      role: 'worker',
      node_id: 12,
      runtime_status: 'running',
      credential_id: 4,
      credential_status: 'active',
      model: 'm',
      model_status: 'verified',
      model_effort: 'medium',
      effort: null,
      max_tokens: 4096,
      provider_type: 'claude',
      base_url: null,
      api_key_encrypted: 'enc',
    };
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM agent_runtimes r')) return Promise.resolve({ rows: [row] });
      return Promise.resolve({ rows: [] });
    });

    const ok = await request(app)
      .get('/api/v1/agent-nodes/12/runtimes/3/provider-config')
      .set('X-API-Key', RUNTIME_TOKEN);
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.api_key).toBe('sk-test');
    expect(ok.headers['cache-control']).toBe('no-store');
    const audit = pool.query.mock.calls.find(([sql]) => sql.includes('provider_config.read'));
    expect(audit[1][1]).toBe('runtime');
    expect(audit[1][2]).toBe('3');
    expect(audit[1][3]).toContain('runtime_credential');

    const wrongNode = await request(app)
      .get('/api/v1/agent-nodes/99/runtimes/3/provider-config')
      .set('X-API-Key', RUNTIME_TOKEN);
    expect(wrongNode.statusCode).toBe(404);
  });

  it('binds runtime heartbeat to the credential runtime and rejects path mismatch', async () => {
    jest.spyOn(AgentRuntimeCredentialService, 'authenticate').mockResolvedValue(runtimeAuthOk());
    const heartbeat = jest.spyOn(AgentNodeService, 'heartbeat').mockResolvedValue({ id: 3, status: 'running' });

    const ok = await request(app)
      .post('/api/v1/agent-runtimes/3/heartbeat')
      .set('X-API-Key', RUNTIME_TOKEN)
      .send({ status: 'running' });
    expect(ok.statusCode).toBe(200);
    expect(heartbeat).toHaveBeenCalledWith(
      expect.objectContaining({ id: 12 }),
      3,
      expect.objectContaining({ status: 'running' })
    );

    heartbeat.mockClear();
    const wrong = await request(app)
      .post('/api/v1/agent-runtimes/4/heartbeat')
      .set('X-API-Key', RUNTIME_TOKEN)
      .send({ status: 'running' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.body.error.code).toBe('RUNTIME_MISMATCH');
    expect(heartbeat).not.toHaveBeenCalled();
  });

  it('keeps legacy node credential plus header working by default', async () => {
    jest.spyOn(AgentNodeService, 'getRuntimeForNode').mockResolvedValue({
      id: 3, role: 'worker', status: 'running', current_project_id: 5,
    });
    mockPickupTicketProject(5);
    TicketService.pickUpTicket.mockResolvedValue({
      id: 1, title: 't', status: 'in_progress', assigned_runtime_id: 3,
    });

    const res = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', NODE_TOKEN)
      .set('X-Agent-Runtime', '3');

    expect(res.statusCode).toBe(200);
    expect(TicketService.pickUpTicket).toHaveBeenCalled();
  });

  it('rejects node credentials on runtime routes when enforcement is enabled', async () => {
    process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE = 'true';
    jest.spyOn(AgentNodeService, 'getRuntimeForNode').mockResolvedValue({
      id: 3, role: 'worker', status: 'running', current_project_id: 5,
    });
    mockPickupTicketProject(5);

    const pickup = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', NODE_TOKEN)
      .set('X-Agent-Runtime', '3');
    expect(pickup.statusCode).toBe(403);
    expect(pickup.body.error.code).toBe('RUNTIME_CREDENTIAL_REQUIRED');
    expect(TicketService.pickUpTicket).not.toHaveBeenCalled();
    expectRuntimeAudit('auth.runtime_credential_required');

    const providerConfig = await request(app)
      .get('/api/v1/agent-nodes/12/runtimes/3/provider-config')
      .set('X-API-Key', NODE_TOKEN);
    expect(providerConfig.statusCode).toBe(403);
    expect(providerConfig.body.error.code).toBe('RUNTIME_CREDENTIAL_REQUIRED');

    const heartbeat = jest.spyOn(AgentNodeService, 'heartbeat');
    const beat = await request(app)
      .post('/api/v1/agent-runtimes/3/heartbeat')
      .set('X-API-Key', NODE_TOKEN)
      .set('X-Agent-Runtime', '3')
      .send({ status: 'running' });
    expect(beat.statusCode).toBe(403);
    expect(beat.body.error.code).toBe('RUNTIME_CREDENTIAL_REQUIRED');
    expect(heartbeat).not.toHaveBeenCalled();
  });

  it('accepts a runtime credential on runtime routes while enforcement is enabled', async () => {
    process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE = 'true';
    jest.spyOn(AgentRuntimeCredentialService, 'authenticate').mockResolvedValue(runtimeAuthOk());
    mockPickupTicketProject(5);
    TicketService.pickUpTicket.mockResolvedValue({
      id: 1, title: 't', status: 'in_progress', assigned_runtime_id: 3,
    });

    const res = await request(app)
      .post('/api/v1/tickets/1/pickup')
      .set('X-API-Key', RUNTIME_TOKEN);
    expect(res.statusCode).toBe(200);
    expect(TicketService.pickUpTicket).toHaveBeenCalled();
  });
});
