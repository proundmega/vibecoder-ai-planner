const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../index');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const Ticket = require('../models/ticket');
const TicketService = require('../services/TicketService');
const PermissionService = require('../services/PermissionService');
const phaseService = require('../services/PhaseService');
const ReviewAttemptStore = require('../services/ReviewAttemptStore');
const { ConflictError, TraceabilityGateError } = require('../errors/HttpError');

jest.mock('../services/ReviewAttemptStore', () => ({
  findById: jest.fn(),
}));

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
}

function approveRequest(body = {}) {
  return request(app)
    .post('/api/v1/tickets/42/review/approve')
    .send(body);
}

describe('POST /tickets/:id/review/approve', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: 7, role: 'member' });
    jest.spyOn(PermissionService, 'hasAnyPermission').mockResolvedValue(true);
    jest.spyOn(Ticket, 'findById').mockResolvedValue({ id: 42, projectId: 5, ownerId: 1 });
    jest.spyOn(TicketService, 'canActOnTicketProject').mockResolvedValue(true);
    jest.spyOn(phaseService, 'transition').mockResolvedValue({
      ticketId: '42',
      fromPhase: 'review',
      toPhase: 'human_approval',
      status: 'review',
    });
    mockReviewerRuntime();
    pool.query.mockImplementation((sql) => {
      if (sql.includes('SELECT status FROM tickets')) {
        return Promise.resolve({ rows: [{ status: 'review' }] });
      }
      if (sql.includes('SELECT project_id FROM tickets')) {
        return Promise.resolve({ rows: [{ project_id: 5 }] });
      }
      if (sql.includes('FROM agent_node_grants')) {
        return Promise.resolve({ rows: [{ id: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
  });

  test('moves the ticket to human_approval as the reviewer agent', async () => {
    const attemptId = '11111111-1111-4111-8111-111111111111';
    ReviewAttemptStore.findById.mockResolvedValue({
      id: attemptId,
      ticket_id: 42,
      status: 'completed',
      verdict: 'approve',
    });

    const response = await approveRequest({ attempt_id: attemptId })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(200);
    expect(phaseService.transition).toHaveBeenCalledWith(
      '42', 'human_approval', 'agent', 3,
      { source: 'review_harness', attemptId }
    );
    expect(response.body.data.toPhase).toBe('human_approval');
  });

  test('moves the ticket as a human from the JWT identity', async () => {
    const response = await approveRequest().set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(200);
    expect(phaseService.transition).toHaveBeenCalledWith(
      '42', 'human_approval', 'human', 7,
      { source: 'review_harness', attemptId: null }
    );
  });

  test('requires an attempt id for a reviewer agent', async () => {
    const response = await approveRequest()
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(400);
    expect(response.body.error.message).toContain('attempt_id is required');
    expect(phaseService.transition).not.toHaveBeenCalled();
  });

  test('refuses a ticket that is not in review status', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('SELECT status FROM tickets')) {
        return Promise.resolve({ rows: [{ status: 'in_progress' }] });
      }
      if (sql.includes('SELECT project_id FROM tickets')) {
        return Promise.resolve({ rows: [{ project_id: 5 }] });
      }
      if (sql.includes('FROM agent_node_grants')) {
        return Promise.resolve({ rows: [{ id: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const response = await approveRequest().set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(409);
    expect(phaseService.transition).not.toHaveBeenCalled();
  });

  test('returns 404 for a missing ticket', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('SELECT status FROM tickets')) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes('SELECT project_id FROM tickets')) {
        return Promise.resolve({ rows: [{ project_id: 5 }] });
      }
      if (sql.includes('FROM agent_node_grants')) {
        return Promise.resolve({ rows: [{ id: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const response = await approveRequest().set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(404);
  });

  test('accepts a completed approve attempt for this ticket', async () => {
    const attemptId = '11111111-1111-4111-8111-111111111111';
    ReviewAttemptStore.findById.mockResolvedValue({
      id: attemptId,
      ticket_id: 42,
      status: 'completed',
      verdict: 'approve',
    });

    const response = await approveRequest({ attempt_id: attemptId })
      .set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(200);
    expect(phaseService.transition).toHaveBeenCalledWith(
      '42', 'human_approval', 'human', 7,
      { source: 'review_harness', attemptId }
    );
  });

  test('rejects an attempt from another ticket', async () => {
    ReviewAttemptStore.findById.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      ticket_id: 99,
      status: 'completed',
      verdict: 'approve',
    });

    const response = await approveRequest({
      attempt_id: '11111111-1111-4111-8111-111111111111',
    }).set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(404);
    expect(phaseService.transition).not.toHaveBeenCalled();
  });

  test('rejects a non-approve or incomplete attempt', async () => {
    for (const attempt of [
      { ticket_id: 42, status: 'completed', verdict: 'request_changes' },
      { ticket_id: 42, status: 'started', verdict: null },
    ]) {
      ReviewAttemptStore.findById.mockResolvedValueOnce({
        id: '11111111-1111-4111-8111-111111111111',
        ...attempt,
      });

      const response = await approveRequest({
        attempt_id: '11111111-1111-4111-8111-111111111111',
      }).set('Authorization', 'Bearer mock-token');

      expect(response.statusCode).toBe(409);
    }
    expect(phaseService.transition).not.toHaveBeenCalled();
  });

  test('surfaces the traceability gate as 409', async () => {
    phaseService.transition.mockRejectedValueOnce(
      new TraceabilityGateError('Traceability gate blocked', { issues: [] })
    );

    const response = await approveRequest().set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(409);
  });
});
