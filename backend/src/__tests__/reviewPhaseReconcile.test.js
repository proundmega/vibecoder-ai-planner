const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../index');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const Ticket = require('../models/ticket');
const TicketService = require('../services/TicketService');
const PermissionService = require('../services/PermissionService');
const phaseService = require('../services/PhaseService');
const { ConflictError } = require('../errors/HttpError');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

function mockReviewerRuntime() {
  jest.spyOn(AgentNodeService, 'authenticateAccessToken').mockResolvedValue({
    status: 'ok',
    node: { id: 12, owner_id: 7 },
  });
  jest.spyOn(AgentNodeService, 'getRuntimeForNode').mockResolvedValue({
    id: 3,
    role: 'reviewer',
    status: 'running',
    current_project_id: 5,
  });
  pool.query.mockImplementation((sql) => {
    if (sql.includes('SELECT project_id FROM tickets')) {
      return Promise.resolve({ rows: [{ project_id: 5 }] });
    }
    if (sql.includes('FROM agent_node_grants')) {
      return Promise.resolve({ rows: [{ id: 1 }] });
    }
    return Promise.resolve({ rows: [] });
  });
}

function reconcileRequest() {
  return request(app).post('/api/v1/tickets/42/phases/reconcile');
}

describe('POST /tickets/:id/phases/reconcile', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: 7, role: 'member' });
    jest.spyOn(PermissionService, 'hasAnyPermission').mockResolvedValue(true);
    jest.spyOn(Ticket, 'findById').mockResolvedValue({ id: 42, projectId: 5, ownerId: 1 });
    jest.spyOn(TicketService, 'canActOnTicketProject').mockResolvedValue(true);
    jest.spyOn(phaseService, 'reconcileToReview').mockResolvedValue({
      ticketId: '42',
      fromPhase: 'draft',
      toPhase: 'review',
      status: 'review',
      idempotent: false,
    });
    mockReviewerRuntime();
  });

  test('reconciles as the reviewer agent from the runtime identity', async () => {
    const response = await reconcileRequest()
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(200);
    expect(phaseService.reconcileToReview).toHaveBeenCalledWith('42', 'agent', 3);
    expect(response.body.data).toMatchObject({
      toPhase: 'review',
      status: 'review',
      idempotent: false,
    });
  });

  test('reconciles as a human from the JWT identity', async () => {
    const response = await reconcileRequest().set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(200);
    expect(phaseService.reconcileToReview).toHaveBeenCalledWith('42', 'human', 7);
  });

  test('surfaces an unsafe phase as 409', async () => {
    phaseService.reconcileToReview.mockRejectedValueOnce(
      new ConflictError("Cannot reconcile phase 'human_approval' to review for ticket 42")
    );

    const response = await reconcileRequest().set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(409);
    expect(response.body.error.message).toContain('human_approval');
  });

  test('rejects a malformed ticket id before reconciling', async () => {
    const response = await request(app)
      .post('/api/v1/tickets/abc/phases/reconcile')
      .set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(400);
    expect(phaseService.reconcileToReview).not.toHaveBeenCalled();
  });
});

describe('GET /tickets/project/:id phase filter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: 7, role: 'member' });
    jest.spyOn(PermissionService, 'hasAnyPermission').mockResolvedValue(true);
    jest.spyOn(TicketService, 'findByStatus').mockResolvedValue([]);
  });

  test('forwards status and phase to the ticket service', async () => {
    const response = await request(app)
      .get('/api/v1/tickets/project/5?status=review&phase=review')
      .set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(200);
    expect(TicketService.findByStatus).toHaveBeenCalledWith(
      '5', 'review', 'review', { userId: 7, role: 'member' });
  });

  test('rejects a phase filter without a status', async () => {
    const response = await request(app)
      .get('/api/v1/tickets/project/5?phase=review')
      .set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(400);
    expect(TicketService.findByStatus).not.toHaveBeenCalled();
  });

  test('rejects an unknown phase filter before the query', async () => {
    const response = await request(app)
      .get('/api/v1/tickets/project/5?status=review&phase=nope')
      .set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(400);
    expect(TicketService.findByStatus).not.toHaveBeenCalled();
  });
});
