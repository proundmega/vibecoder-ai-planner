const request = require('supertest');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/AgentNodeService', () => ({
  authenticateAccessToken: jest.fn(),
  getRuntimeForNode: jest.fn(),
}));

const app = require('../index');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');

/**
 * fg-139 FR2/NFR4: a granted merger runtime is merge-only. Even with an active
 * merger grant it is denied every edit, push/review, approve and review-write
 * route because the runtime role allowlists exclude `merger`.
 */
describe('merger runtime route denial (fg-139 FR2/NFR4)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    AgentNodeService.authenticateAccessToken.mockResolvedValue({
      status: 'ok',
      node: { id: 12, owner_id: 2 },
    });
    AgentNodeService.getRuntimeForNode.mockResolvedValue({
      id: 3,
      role: 'merger',
      status: 'running',
      current_project_id: 5,
    });
    pool.query.mockImplementation((sql) => {
      const text = String(sql);
      if (text.includes('SELECT project_id FROM tickets')) {
        return Promise.resolve({ rows: [{ project_id: 5 }] });
      }
      if (text.includes('FROM agent_node_grants')) {
        // The grant exists; denial must come from the closed role allowlist.
        return Promise.resolve({ rows: [{ id: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
  });

  function mergerRequest(req) {
    return req
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');
  }

  const deniedRoutes = [
    ['ticket edit', () => mergerRequest(request(app).put('/api/v1/tickets/42')).send({ title: 'x' })],
    ['review request (push)', () => mergerRequest(request(app).post('/api/v1/git/42/review')).send({})],
    ['review branch update (push)', () => mergerRequest(request(app).post('/api/v1/git/42/review/update-branch')).send({})],
    ['review attempt start', () => mergerRequest(request(app).post('/api/v1/tickets/42/review/attempts')).send({ reviewedSha: 'a'.repeat(40) })],
    ['review approve', () => mergerRequest(request(app).post('/api/v1/tickets/42/review/approve')).send({})],
    ['review request-changes', () => mergerRequest(request(app).post('/api/v1/tickets/42/review/request-changes')).send({})],
  ];

  it.each(deniedRoutes)('denies a granted merger runtime on %s', async (_label, build) => {
    const response = await build();

    expect(response.statusCode).toBe(403);
    expect(response.body).toMatchObject({
      success: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Runtime role cannot perform this action',
      },
    });
  });

  test('denials are audited as role denials for the merger runtime', async () => {
    await mergerRequest(request(app).put('/api/v1/tickets/42')).send({ title: 'x' });

    const audit = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO agent_node_auth_events'));
    expect(audit).toBeTruthy();
    expect(audit[1][2]).toBe('auth.role_denied');
    expect(audit[1][3]).toBe('runtime');
    expect(audit[1][4]).toBe('3');
    expect(audit[1][6]).toContain('merger');
  });
});
