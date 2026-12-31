const request = require('supertest');
const app = require('../index');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

jest.mock('../services/PermissionService', () => ({
  hasPermission: jest.fn().mockResolvedValue(true),
  hasAnyPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/QualityTrendsService', () => ({
  getProjectTrends: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const PermissionService = require('../services/PermissionService');
const QualityTrendsService = require('../services/QualityTrendsService');

const PAYLOAD = {
  projectId: 5,
  generatedAt: '2026-12-30T00:00:00.000Z',
  range: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-30T00:00:00.000Z', days: 29 },
  filters: { limit: 50, profileId: null },
  evaluation: { instrumented: true, runs: [], trend: [] },
  calibration: { instrumented: true, runCount: 0, trend: [] },
  judge: { instrumented: false, observed: 0, trend: [] },
  qa: { instrumented: true, total: 0, byProfile: [], byTicket: [], trend: [] },
};

function jwtAuth() {
  return { Authorization: 'Bearer mock-token' };
}

describe('fg-171 quality trends routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({
      userId: 'user-1', id: 'user-1', email: 'member@test.com', role: 'member',
    });
    PermissionService.hasPermission.mockResolvedValue(true);
    QualityTrendsService.getProjectTrends.mockResolvedValue(PAYLOAD);
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM projects p')) {
        return Promise.resolve({ rows: [{ owner_id: 1, is_member: true }] });
      }
      return Promise.resolve({ rows: [] });
    });
  });

  test('FR1 returns project-scoped quality trends for a member', async () => {
    const response = await request(app)
      .get('/api/v1/projects/5/quality/trends?days=14&limit=25')
      .set(jwtAuth());

    expect(response.statusCode).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toEqual(PAYLOAD);
    expect(QualityTrendsService.getProjectTrends).toHaveBeenCalledWith('5', {
      from: undefined,
      to: undefined,
      days: 14,
      limit: 25,
      profileId: undefined,
    });
  });

  test('NFR1 rejects invalid query bounds and malformed profile ids', async () => {
    const tooManyDays = await request(app)
      .get('/api/v1/projects/5/quality/trends?days=367')
      .set(jwtAuth());
    expect(tooManyDays.statusCode).toBe(400);
    expect(tooManyDays.body.error.code).toBe('VALIDATION_ERROR');

    const badLimit = await request(app)
      .get('/api/v1/projects/5/quality/trends?limit=101')
      .set(jwtAuth());
    expect(badLimit.statusCode).toBe(400);

    const badProfile = await request(app)
      .get('/api/v1/projects/5/quality/trends?profileId=not-a-uuid')
      .set(jwtAuth());
    expect(badProfile.statusCode).toBe(400);

    const badDate = await request(app)
      .get('/api/v1/projects/5/quality/trends?from=not-a-date')
      .set(jwtAuth());
    expect(badDate.statusCode).toBe(400);
    expect(QualityTrendsService.getProjectTrends).not.toHaveBeenCalled();
  });

  test('NFR2 requires an operator JWT with DASHBOARD_READ and project membership', async () => {
    const agentDenied = await request(app)
      .get('/api/v1/projects/5/quality/trends')
      .set('X-API-Key', 'at_valid');
    expect(agentDenied.statusCode).toBe(401);

    const userRole = await request(app)
      .get('/api/v1/projects/5/quality/trends')
      .set(jwtAuth());
    expect(userRole.statusCode).toBe(200);
    expect(QualityTrendsService.getProjectTrends).toHaveBeenCalledTimes(1);

    jwt.verify.mockReturnValueOnce({
      userId: 'solo', id: 'solo', email: 'user@test.com', role: 'user',
    });
    const deniedRole = await request(app)
      .get('/api/v1/projects/5/quality/trends')
      .set(jwtAuth());
    expect(deniedRole.statusCode).toBe(403);
    expect(deniedRole.body.error.message).toContain('Operator permission required');

    jest.clearAllMocks();
    jwt.verify.mockReturnValue({
      userId: 'user-1', id: 'user-1', email: 'member@test.com', role: 'member',
    });
    PermissionService.hasPermission.mockResolvedValue(true);
    QualityTrendsService.getProjectTrends.mockResolvedValue(PAYLOAD);
    pool.query.mockResolvedValueOnce({ rows: [{ owner_id: 99, is_member: false }] });
    const nonMember = await request(app)
      .get('/api/v1/projects/5/quality/trends')
      .set(jwtAuth());
    expect(nonMember.statusCode).toBe(403);
    expect(nonMember.body.error.message).toContain('Not a member');

    pool.query.mockResolvedValueOnce({ rows: [] });
    const missing = await request(app)
      .get('/api/v1/projects/999/quality/trends')
      .set(jwtAuth());
    expect(missing.statusCode).toBe(404);
  });

  test('NFR2 denies a member without DASHBOARD_READ permission', async () => {
    PermissionService.hasPermission.mockResolvedValueOnce(false);
    const response = await request(app)
      .get('/api/v1/projects/5/quality/trends')
      .set(jwtAuth());
    expect(response.statusCode).toBe(403);
    expect(response.body.error.message).toContain('DASHBOARD_READ');
  });

  test('FR1 allows super_admin without membership lookup', async () => {
    jwt.verify.mockReturnValueOnce({
      userId: 'admin', id: 'admin', email: 'admin@test.com', role: 'super_admin',
    });
    const response = await request(app)
      .get('/api/v1/projects/5/quality/trends')
      .set(jwtAuth());
    expect(response.statusCode).toBe(200);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
