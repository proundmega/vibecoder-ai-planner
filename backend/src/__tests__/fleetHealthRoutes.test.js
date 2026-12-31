const request = require('supertest');
const app = require('../index');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn().mockReturnValue({ userId: 'user-1', email: 'user@test.com', role: 'member' }),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

jest.mock('../services/PermissionService', () => ({
  hasPermission: jest.fn().mockResolvedValue(true),
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/FleetHealthService', () => ({
  getHealth: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const PermissionService = require('../services/PermissionService');
const FleetHealthService = require('../services/FleetHealthService');

const HEALTH = {
  generatedAt: '2026-12-30T00:00:00.000Z',
  scope: { projectId: null, global: false },
  summary: { status: 'healthy', alertsTotal: 0 },
  nodes: [],
  runtimes: [],
  models: [],
  alerts: [],
};

describe('Fleet health API (fg-54 D13 / fg-179 FR1, NFR1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({
      userId: 'user-1', id: 'user-1', email: 'user@test.com', role: 'member',
    });
    PermissionService.hasPermission.mockResolvedValue(true);
    pool.query.mockResolvedValue({ rows: [] });
    FleetHealthService.getHealth.mockResolvedValue(HEALTH);
  });

  it('returns a scoped health snapshot for an authenticated member', async () => {
    const res = await request(app)
      .get('/api/v1/fleet/health?severity=critical&kind=node_down&nodeId=3&limit=10')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.summary.status).toBe('healthy');
    expect(FleetHealthService.getHealth).toHaveBeenCalledWith({
      scope: { projectId: null, userId: 'user-1', allProjects: false },
      filters: { severity: 'critical', kind: 'node_down', nodeId: 3, runtimeId: null, limit: 10 },
    });
  });

  it('validates a requested project and passes its scope', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ owner_id: 'other', is_member: true }],
    });
    const res = await request(app)
      .get('/api/v1/fleet/health?projectId=5')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(200);
    expect(FleetHealthService.getHealth).toHaveBeenCalledWith({
      scope: { projectId: 5, userId: 'user-1', allProjects: false },
      filters: {
        severity: null, kind: null, nodeId: null, runtimeId: null, limit: null,
      },
    });
  });

  it('rejects a non-member of the requested project', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ owner_id: 'other', is_member: false }],
    });
    const res = await request(app)
      .get('/api/v1/fleet/health?projectId=5')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(FleetHealthService.getHealth).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing project', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    const res = await request(app)
      .get('/api/v1/fleet/health?projectId=999')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(404);
    expect(FleetHealthService.getHealth).not.toHaveBeenCalled();
  });

  it('gives super_admin a global scope without a project filter', async () => {
    jwt.verify.mockReturnValue({
      userId: 'root', id: 'root', role: 'super_admin',
    });
    const res = await request(app)
      .get('/api/v1/fleet/health')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(200);
    expect(FleetHealthService.getHealth).toHaveBeenCalledWith({
      scope: { projectId: null, userId: 'root', allProjects: true },
      filters: expect.any(Object),
    });
  });

  it('rejects agents, legacy user-role JWTs and missing DASHBOARD_READ', async () => {
    const agentRes = await request(app)
      .get('/api/v1/fleet/health')
      .set('X-API-Key', 'at_agent');
    expect(agentRes.statusCode).toBe(401);

    jwt.verify.mockReturnValue({ userId: 'u2', role: 'user' });
    const userRes = await request(app)
      .get('/api/v1/fleet/health')
      .set('Authorization', 'Bearer token');
    expect(userRes.statusCode).toBe(403);

    jwt.verify.mockReturnValue({ userId: 'u3', role: 'member' });
    PermissionService.hasPermission.mockResolvedValue(false);
    const noPerm = await request(app)
      .get('/api/v1/fleet/health')
      .set('Authorization', 'Bearer token');
    expect(noPerm.statusCode).toBe(403);
    expect(FleetHealthService.getHealth).not.toHaveBeenCalled();
  });

  it('rejects invalid query filters before calling the service', async () => {
    const res = await request(app)
      .get('/api/v1/fleet/health?severity=catastrophic&limit=500')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(FleetHealthService.getHealth).not.toHaveBeenCalled();
  });
});
