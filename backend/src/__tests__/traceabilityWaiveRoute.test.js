const request = require('supertest');

jest.mock('../db', () => {
  const pool = {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  };
  return { pool };
});

const mockHasAnyPermission = jest.fn().mockResolvedValue(true);
jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: (...args) => mockHasAnyPermission(...args),
  hasPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/RequirementTraceService', () => ({
  waive: jest.fn().mockResolvedValue({ ticketId: '42', counts: {} }),
  revokeWaiver: jest.fn().mockResolvedValue({ ticketId: '42', counts: {} }),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn().mockReturnValue({ userId: 7, id: 7, email: 'user@test.com', role: 'project_admin' }),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

const RequirementTraceService = require('../services/RequirementTraceService');
const app = require('../index');

beforeEach(() => {
  jest.clearAllMocks();
  mockHasAnyPermission.mockResolvedValue(true);
  RequirementTraceService.waive.mockResolvedValue({ ticketId: '42', counts: {} });
  RequirementTraceService.revokeWaiver.mockResolvedValue({ ticketId: '42', counts: {} });
});

describe('traceability waiver route', () => {
  test('a human with TICKET_TRACEABILITY_WAIVE grants a scoped waiver', async () => {
    const res = await request(app)
      .post('/api/v1/tickets/42/traceability/waive')
      .set('Authorization', 'Bearer user-token')
      .send({
        requirementIds: ['FR1', 'FR2'],
        reason: 'tracked in the follow-up ticket',
        expiresAt: '2026-12-31T00:00:00.000Z',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockHasAnyPermission).toHaveBeenCalledWith('project_admin', ['TICKET_TRACEABILITY_WAIVE']);
    expect(RequirementTraceService.waive).toHaveBeenCalledWith(
      '42',
      ['FR1', 'FR2'],
      { reason: 'tracked in the follow-up ticket', expiresAt: '2026-12-31T00:00:00.000Z' },
      { type: 'user', userId: 7, role: 'project_admin' }
    );
  });

  test('a human without the permission cannot waive', async () => {
    mockHasAnyPermission.mockResolvedValue(false);

    const res = await request(app)
      .post('/api/v1/tickets/42/traceability/waive')
      .set('Authorization', 'Bearer user-token')
      .send({ requirementIds: ['FR1'], reason: 'skip' });

    expect(res.status).toBe(403);
    expect(RequirementTraceService.waive).not.toHaveBeenCalled();
  });

  test('an agent API key cannot waive (waivers are human-only)', async () => {
    const res = await request(app)
      .post('/api/v1/tickets/42/traceability/waive')
      .set('X-API-Key', 'test-agent')
      .send({ requirementIds: ['FR1'], reason: 'skip' });

    expect(res.status).toBe(401);
    expect(RequirementTraceService.waive).not.toHaveBeenCalled();
  });

  test('a human with the permission revokes a waiver', async () => {
    const res = await request(app)
      .delete('/api/v1/tickets/42/traceability/waive/FR1')
      .set('Authorization', 'Bearer user-token');

    expect(res.status).toBe(200);
    expect(RequirementTraceService.revokeWaiver).toHaveBeenCalledWith(
      '42',
      'FR1',
      { type: 'user', userId: 7, role: 'project_admin' }
    );
  });
});
