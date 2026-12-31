jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

const { pool } = require('../db');
const AgentTokenService = require('../services/AgentTokenService');
const service = require('../services/AgentRuntimeCredentialService');

function mockClient(handlers) {
  const query = jest.fn((sql, params) => {
    for (const [needle, value] of handlers) {
      if (sql.includes(needle)) {
        return Promise.resolve(typeof value === 'function' ? value(params) : value);
      }
    }
    return Promise.resolve({ rows: [] });
  });
  return { query, release: jest.fn() };
}

function credentialRow(rawToken, overrides = {}) {
  const future = new Date(Date.now() + 10 * 60 * 1000);
  return {
    credential_id: 70,
    token_hash: AgentTokenService.hash(rawToken),
    credential_expires_at: future,
    credential_revoked_at: null,
    runtime_id: 3,
    node_id: 12,
    runtime_name: 'workers-1',
    runtime_role: 'worker',
    model_id: 5,
    concurrency: 1,
    effort: null,
    runtime_status: 'running',
    current_project_id: 5,
    runtime_last_seen_at: null,
    runtime_created_at: new Date(),
    runtime_updated_at: new Date(),
    node_record_id: 12,
    owner_id: 7,
    node_name: 'host-1',
    hostname: 'host-1.local',
    fingerprint: null,
    node_status: 'active',
    node_last_seen_at: null,
    node_created_at: new Date(),
    ...overrides,
  };
}

function auditEvents() {
  return pool.query.mock.calls
    .filter(([sql]) => String(sql).includes('agent_node_auth_events'))
    .map(([sql, params]) => ({ sql, params }));
}

// Covers fg-177 FR1, FR2, FR4, NFR1, NFR2, NFR3.
describe('AgentRuntimeCredentialService (fg-177 FR1/FR2/FR4/NFR1/NFR2/NFR3)', () => {
  const rawToken = AgentTokenService.generate('runtime');

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS;
    delete process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE;
    pool.query.mockResolvedValue({ rows: [] });
  });

  it('generates a distinct rt_ runtime token kind', () => {
    expect(AgentTokenService.prefixFor('runtime')).toBe('rt_');
    expect(AgentTokenService.kindOf(rawToken)).toBe('runtime');
    expect(AgentTokenService.generate('runtime')).toMatch(/^rt_[A-Za-z0-9_-]{43}$/);
    expect(service.isRuntimeToken(rawToken)).toBe(true);
    expect(service.isRuntimeToken('at_abc')).toBe(false);
    expect(service.isRuntimeToken('rt_short')).toBe(false);
  });

  it('issues a one-time secret and stores only its hash/prefix/expiry', async () => {
    const client = mockClient([
      ['FROM agent_runtimes r', {
        rows: [{ id: 3, runtime_status: 'running', node_status: 'active' }],
      }],
      ['SELECT id FROM agent_runtime_credentials', { rows: [] }],
      ['INSERT INTO agent_runtime_credentials', (params) => ({
        rows: [{
          id: 70,
          runtime_id: 3,
          token_prefix: params[1],
          expires_at: params[3],
          created_at: new Date(),
        }],
      })],
    ]);
    pool.connect.mockResolvedValue(client);

    const issued = await service.issueForRuntime(12, '3', { ip: '127.0.0.1' });

    expect(issued).toMatchObject({
      id: 70,
      runtime_id: 3,
      rotated: false,
    });
    expect(issued.token).toMatch(/^rt_/);
    expect(issued.token_prefix).toBe(AgentTokenService.lookupPrefix(issued.token));
    expect(issued.expires_at).toBeInstanceOf(Date);

    const insert = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO agent_runtime_credentials'));
    expect(insert[1]).toEqual([
      3,
      AgentTokenService.lookupPrefix(issued.token),
      AgentTokenService.hash(issued.token),
      issued.expires_at,
    ]);
    // The raw secret is never persisted or audited.
    const leaked = client.query.mock.calls.some(([, params]) =>
      (params || []).some((value) => typeof value === 'string' && value === issued.token)
    );
    expect(leaked).toBe(false);
    const audit = client.query.mock.calls.find(([sql, params]) =>
      sql.includes('agent_node_auth_events')
        && Array.isArray(params) && params[2] === 'runtime_credential.issued'
    );
    expect(audit).toBeTruthy();
    expect(audit[1][6]).not.toContain(issued.token);
    expect(client.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true);
  });

  it('rotates by revoking the previous active credential in the same transaction', async () => {
    const client = mockClient([
      ['FROM agent_runtimes r', {
        rows: [{ id: 3, runtime_status: 'pending', node_status: 'active' }],
      }],
      ['SELECT id FROM agent_runtime_credentials', { rows: [{ id: 69 }] }],
      ['UPDATE agent_runtime_credentials\n              SET revoked_at', { rows: [] }],
      ['INSERT INTO agent_runtime_credentials', (params) => ({
        rows: [{
          id: 71,
          runtime_id: 3,
          token_prefix: params[1],
          expires_at: params[3],
          created_at: new Date(),
        }],
      })],
      ['SET replaced_by_id = $1', { rows: [] }],
    ]);
    pool.connect.mockResolvedValue(client);

    const issued = await service.issueForRuntime(12, 3);

    expect(issued.rotated).toBe(true);
    const revoke = client.query.mock.calls.find(([sql]) => sql.includes('SET revoked_at = NOW(), rotated_at = NOW()'));
    expect(revoke[1]).toEqual([3]);
    const relink = client.query.mock.calls.find(([sql]) => sql.includes('SET replaced_by_id = $1'));
    expect(relink[1]).toEqual([71, [69]]);
    const audit = client.query.mock.calls.find(([sql, params]) =>
      sql.includes('agent_node_auth_events')
        && Array.isArray(params) && params[2] === 'runtime_credential.issued'
        && params[6].includes('"rotated":true')
    );
    expect(audit).toBeTruthy();
  });

  it('bounds TTL between 5 minutes and 7 days with a 24h default', () => {
    expect(service.ttlSeconds()).toBe(24 * 60 * 60);
    process.env.AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS = '1';
    expect(service.ttlSeconds()).toBe(300);
    process.env.AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS = '999999999';
    expect(service.ttlSeconds()).toBe(7 * 24 * 60 * 60);
    process.env.AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS = 'garbage';
    expect(service.ttlSeconds()).toBe(24 * 60 * 60);
    process.env.AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS = '3600';
    expect(service.ttlSeconds()).toBe(3600);
  });

  it('rejects foreign, stopped or node-revoked runtimes on issue', async () => {
    pool.connect.mockResolvedValue(mockClient([
      ['FROM agent_runtimes r', { rows: [] }],
    ]));
    await expect(service.issueForRuntime(12, 3)).rejects.toMatchObject({
      status: 404, code: 'RUNTIME_NOT_FOUND',
    });

    pool.connect.mockResolvedValue(mockClient([
      ['FROM agent_runtimes r', { rows: [{ id: 3, runtime_status: 'stopped', node_status: 'active' }] }],
    ]));
    await expect(service.issueForRuntime(12, 3)).rejects.toMatchObject({
      status: 409, code: 'RUNTIME_STOPPED',
    });

    pool.connect.mockResolvedValue(mockClient([
      ['FROM agent_runtimes r', { rows: [{ id: 3, runtime_status: 'running', node_status: 'revoked' }] }],
    ]));
    await expect(service.issueForRuntime(12, 3)).rejects.toMatchObject({
      status: 409, code: 'NODE_REVOKED',
    });

    await expect(service.issueForRuntime('bad', 3)).rejects.toMatchObject({
      status: 404, code: 'RUNTIME_NOT_FOUND',
    });
  });

  it('revokes active credentials for a node-scoped runtime and audits without a secret', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('SELECT id FROM agent_runtimes')) return Promise.resolve({ rows: [{ id: 3 }] });
      if (sql.includes('UPDATE agent_runtime_credentials')) {
        return Promise.resolve({ rows: [{ id: 70 }, { id: 71 }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const result = await service.revokeForRuntime(12, '3', { ip: '127.0.0.1' });

    expect(result).toEqual({ runtime_id: 3, revoked: 2 });
    const update = pool.query.mock.calls.find(([sql]) => sql.includes('UPDATE agent_runtime_credentials'));
    expect(update[0]).toContain('revoked_at = NOW()');
    expect(update[1]).toEqual([3]);
    const events = auditEvents();
    expect(events.some(({ params }) => params[2] === 'runtime_credential.revoked')).toBe(true);
    expect(events.every(({ params }) => !JSON.stringify(params).includes('rt_'))).toBe(true);
  });

  it('rejects revoking a runtime that belongs to another node', async () => {
    pool.query.mockResolvedValue({ rows: [] });
    await expect(service.revokeForRuntime(12, 3)).rejects.toMatchObject({
      status: 404, code: 'RUNTIME_NOT_FOUND',
    });
  });

  it('authenticates a valid runtime credential as that runtime and updates last_used_at', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM agent_runtime_credentials c')) {
        return Promise.resolve({ rows: [credentialRow(rawToken)] });
      }
      return Promise.resolve({ rows: [] });
    });

    const result = await service.authenticate(rawToken);

    expect(result.status).toBe('ok');
    expect(result.credential).toMatchObject({ id: 70, runtime_id: 3 });
    expect(result.runtime).toMatchObject({
      id: 3,
      node_id: 12,
      name: 'workers-1',
      role: 'worker',
      status: 'running',
      current_project_id: 5,
    });
    expect(result.node).toMatchObject({ id: 12, owner_id: 7, status: 'active' });
    const touched = pool.query.mock.calls.find(([sql]) => sql.includes('SET last_used_at = NOW()'));
    expect(touched[1]).toEqual([70]);
  });

  it('rejects forged, malformed, expired, revoked and node-revoked credentials with audit', async () => {
    const forged = AgentTokenService.generate('runtime');
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM agent_runtime_credentials c')) {
        return Promise.resolve({ rows: [credentialRow(rawToken)] });
      }
      return Promise.resolve({ rows: [] });
    });
    expect(await service.authenticate(forged)).toMatchObject({
      status: 'invalid', code: 'RUNTIME_CREDENTIAL_INVALID',
    });

    pool.query.mockClear();
    expect(await service.authenticate('not-a-runtime-token')).toMatchObject({ status: 'invalid' });
    expect(auditEvents().some(({ params }) => params[2] === 'auth.runtime_credential_invalid')).toBe(true);

    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM agent_runtime_credentials c')) {
        return Promise.resolve({
          rows: [credentialRow(rawToken, { credential_expires_at: new Date(Date.now() - 1000) })],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    expect(await service.authenticate(rawToken)).toMatchObject({
      status: 'expired', code: 'RUNTIME_CREDENTIAL_EXPIRED',
    });
    expect(auditEvents().some(({ params }) => params[2] === 'auth.runtime_credential_expired')).toBe(true);

    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM agent_runtime_credentials c')) {
        return Promise.resolve({
          rows: [credentialRow(rawToken, { credential_revoked_at: new Date() })],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    expect(await service.authenticate(rawToken)).toMatchObject({
      status: 'revoked', code: 'RUNTIME_CREDENTIAL_REVOKED',
    });
    expect(auditEvents().some(({ params }) => params[2] === 'auth.runtime_credential_revoked')).toBe(true);

    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM agent_runtime_credentials c')) {
        return Promise.resolve({
          rows: [credentialRow(rawToken, { node_status: 'revoked' })],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    expect(await service.authenticate(rawToken)).toMatchObject({
      status: 'revoked', code: 'RUNTIME_CREDENTIAL_REVOKED',
    });
  });

  it('parses the enforcement flag explicitly (default off)', () => {
    expect(service.isEnforcementEnabled()).toBe(false);
    for (const value of ['1', 'true', 'TRUE', 'yes', 'on']) {
      process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE = value;
      expect(service.isEnforcementEnabled()).toBe(true);
    }
    for (const value of ['0', 'false', 'off', '']) {
      process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE = value;
      expect(service.isEnforcementEnabled()).toBe(false);
    }
  });
});
