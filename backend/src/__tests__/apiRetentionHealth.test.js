const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../index');
const RetentionService = require('../services/GitWebhookDeliveryRetentionService');

jest.mock('../db', () => {
  const mockPool = {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  };
  return { pool: mockPool };
});

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn(async (role) => role === 'super_admin'),
}));

jest.mock('../services/GitWebhookDeliveryRetentionService', () => ({
  health: jest.fn(),
}));

describe('FG-110 retention health endpoint', () => {
  const payload = {
    status: 'healthy',
    retention: {
      days: 90,
      intervalSeconds: 21600,
      batchSize: 1000,
      maxBatches: 20,
      failureAlertThreshold: 3,
      staleAfterSeconds: 43200,
    },
    inventory: {
      rows: { received: 1, applied: 2, ignored: 0, failed: 0 },
      total: 3,
      oldestReceivedAt: '2026-11-01T00:00:00.000Z',
    },
    inventoryAvailable: true,
    runtime: {
      lastSuccessAt: '2026-12-06T12:00:00.000Z',
      consecutiveFailures: 0,
      activeAlerts: [],
    },
    checkedAt: '2026-12-06T12:00:00.000Z',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    RetentionService.health.mockResolvedValue(payload);
  });

  it('FG-110 FR1: rejects a request without a token', async () => {
    const res = await request(app).get('/api/v1/admin/retention/health');

    expect(res.status).toBe(401);
    expect(RetentionService.health).not.toHaveBeenCalled();
  });

  it('FG-110 FR1: rejects a non-super-admin role', async () => {
    jwt.verify.mockReturnValue({ userId: 2, role: 'project_admin' });

    const res = await request(app)
      .get('/api/v1/admin/retention/health')
      .set('Authorization', 'Bearer mock-token');

    expect(res.status).toBe(403);
    expect(RetentionService.health).not.toHaveBeenCalled();
  });

  it('FG-110 FR1/FR2: returns the health payload for super_admin', async () => {
    jwt.verify.mockReturnValue({ userId: 1, role: 'super_admin' });

    const res = await request(app)
      .get('/api/v1/admin/retention/health')
      .set('Authorization', 'Bearer mock-token');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: payload });
    expect(RetentionService.health).toHaveBeenCalledTimes(1);
  });

  it('FG-110 FR3: returns 500 when the service throws', async () => {
    jwt.verify.mockReturnValue({ userId: 1, role: 'super_admin' });
    RetentionService.health.mockRejectedValueOnce(new Error('boom'));

    const res = await request(app)
      .get('/api/v1/admin/retention/health')
      .set('Authorization', 'Bearer mock-token');

    expect(res.status).toBe(500);
  });
});
