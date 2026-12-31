const request = require('supertest');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('../models/project', () => ({
  findById: jest.fn(),
}));

jest.mock('../models/ticket', () => ({
  findByProject: jest.fn(),
  findArchivedByProject: jest.fn(),
  findByStatus: jest.fn(),
  findById: jest.fn(),
}));

jest.mock('../services/DependencyService', () => ({
  enrich: jest.fn(async tickets => tickets),
  assertReady: jest.fn(),
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
  sign: jest.fn(() => 'mock-token'),
}));

const app = require('../index');
const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const Project = require('../models/project');
const Ticket = require('../models/ticket');

const PROJECT = { id: 10, ownerId: 7, name: 'Owned', description: '' };

function asUser(payload = {}) {
  jwt.verify.mockReturnValue({
    userId: 7, id: 7, email: 'user@example.test', role: 'member', ...payload,
  });
}

describe('fg-175 FR1 project/ticket read routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
    pool.query.mockResolvedValue({ rows: [] });
    Project.findById.mockResolvedValue(PROJECT);
    Ticket.findByProject.mockResolvedValue([{ id: 1, title: 'Ticket' }]);
    Ticket.findArchivedByProject.mockResolvedValue([{ id: 2, title: 'Archived' }]);
    Ticket.findByStatus.mockResolvedValue([{ id: 3, title: 'Backlog' }]);
    asUser();
  });

  test('owner, member and super_admin can read the project', async () => {
    const owner = await request(app)
      .get('/api/v1/projects/10')
      .set('Authorization', 'Bearer token');
    expect(owner.statusCode).toBe(200);
    expect(owner.body.data.ticketIds).toEqual([1]);

    pool.query.mockResolvedValue({ rows: [{ ok: 1 }] });
    asUser({ userId: 30, id: 30 });
    const member = await request(app)
      .get('/api/v1/projects/10')
      .set('Authorization', 'Bearer token');
    expect(member.statusCode).toBe(200);

    pool.query.mockClear();
    asUser({ userId: 99, id: 99, role: 'super_admin' });
    const admin = await request(app)
      .get('/api/v1/projects/10')
      .set('Authorization', 'Bearer token');
    expect(admin.statusCode).toBe(200);
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('an outsider receives 403 and no tickets for project reads', async () => {
    asUser({ userId: 40, id: 40 });
    pool.query.mockResolvedValue({ rows: [] });

    const project = await request(app)
      .get('/api/v1/projects/10')
      .set('Authorization', 'Bearer token');
    expect(project.statusCode).toBe(403);
    expect(project.body.error.code).toBe('FORBIDDEN');

    const tickets = await request(app)
      .get('/api/v1/projects/10/tickets')
      .set('Authorization', 'Bearer token');
    expect(tickets.statusCode).toBe(403);
    expect(tickets.body.success).toBe(false);
    expect(Ticket.findByProject).not.toHaveBeenCalled();
    pool.query.mockResolvedValue({ rows: [] });

    const archived = await request(app)
      .get('/api/v1/projects/10/tickets?archived=true')
      .set('Authorization', 'Bearer token');
    expect(archived.statusCode).toBe(403);
    expect(Ticket.findArchivedByProject).not.toHaveBeenCalled();

    const byStatus = await request(app)
      .get('/api/v1/projects/10/tickets/status/backlog')
      .set('Authorization', 'Bearer token');
    expect(byStatus.statusCode).toBe(403);
    expect(Ticket.findByStatus).not.toHaveBeenCalled();
  });

  test('missing project returns 404', async () => {
    Project.findById.mockResolvedValue(null);

    const response = await request(app)
      .get('/api/v1/projects/10')
      .set('Authorization', 'Bearer token');

    expect(response.statusCode).toBe(404);
  });

  test('member reads project tickets and status-filtered tickets', async () => {
    asUser({ userId: 30, id: 30 });
    pool.query.mockResolvedValue({ rows: [{ ok: 1 }] });

    const tickets = await request(app)
      .get('/api/v1/projects/10/tickets')
      .set('Authorization', 'Bearer token');
    expect(tickets.statusCode).toBe(200);
    expect(tickets.body.data).toEqual([{ id: 1, title: 'Ticket' }]);

    const byStatus = await request(app)
      .get('/api/v1/projects/10/tickets/status/backlog')
      .set('Authorization', 'Bearer token');
    expect(byStatus.statusCode).toBe(200);
    expect(byStatus.body.data).toEqual([{ id: 3, title: 'Backlog' }]);
  });

  test('ticket owner can read ticket detail without project membership; outsider gets 403', async () => {
    Ticket.findById.mockResolvedValue({
      id: 1, projectId: 10, ownerId: 7, title: 'Owned ticket', assigneeId: null,
    });
    asUser({ userId: 7, id: 7 });
    const owner = await request(app)
      .get('/api/v1/tickets/1')
      .set('Authorization', 'Bearer token');
    expect(owner.statusCode).toBe(200);
    expect(owner.body.data.id).toBe(1);

    pool.query.mockResolvedValue({ rows: [] });
    asUser({ userId: 40, id: 40 });
    const outsider = await request(app)
      .get('/api/v1/tickets/1')
      .set('Authorization', 'Bearer token');
    expect(outsider.statusCode).toBe(403);
    expect(outsider.body.success).toBe(false);
  });
});
