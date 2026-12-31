const request = require('supertest');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('../services/TicketService', () => ({
  archive: jest.fn(),
  restore: jest.fn(),
  findByProject: jest.fn(),
  findArchivedByProject: jest.fn(),
  findByStatus: jest.fn(),
  getOne: jest.fn(),
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
  resolvePermissions: jest.fn().mockResolvedValue(new Set()),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(() => ({ userId: 7, id: 7, email: 'user@example.test', role: 'member' })),
  sign: jest.fn(() => 'mock-token'),
}));

const app = require('../index');
const TicketService = require('../services/TicketService');

describe('ticket archive routes (UX-3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('POST /api/v1/tickets/:id/archive archives the ticket', async () => {
    TicketService.archive.mockResolvedValue(undefined);

    const res = await request(app)
      .post('/api/v1/tickets/12/archive')
      .set('Authorization', 'Bearer jwt-token');

    expect(res.statusCode).toBe(200);
    expect(TicketService.archive).toHaveBeenCalledWith('12', 7, 'member');
    expect(res.body).toEqual({ success: true, data: { message: 'Ticket archived' } });
  });

  test('POST /api/v1/tickets/:id/restore restores the ticket', async () => {
    TicketService.restore.mockResolvedValue(undefined);

    const res = await request(app)
      .post('/api/v1/tickets/12/restore')
      .set('Authorization', 'Bearer jwt-token');

    expect(res.statusCode).toBe(200);
    expect(TicketService.restore).toHaveBeenCalledWith('12', 7, 'member');
    expect(res.body).toEqual({ success: true, data: { message: 'Ticket restored' } });
  });

  test('GET /api/v1/projects/:id/tickets?archived=true lists archived tickets', async () => {
    TicketService.findArchivedByProject.mockResolvedValue([{ id: '9', archivedAt: '2026-01-01T00:00:00Z' }]);

    const res = await request(app)
      .get('/api/v1/projects/4/tickets?archived=true')
      .set('Authorization', 'Bearer jwt-token');

    expect(res.statusCode).toBe(200);
    expect(TicketService.findArchivedByProject).toHaveBeenCalledWith('4', 7, 'member');
    expect(res.body.data).toEqual([{ id: '9', archivedAt: '2026-01-01T00:00:00Z' }]);
  });
});
