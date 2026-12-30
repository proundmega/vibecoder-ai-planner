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
const AutonomyGateService = require('../services/AutonomyGateService');
const QaVerificationService = require('../services/QaVerificationService');
const { TraceabilityGateError } = require('../errors/HttpError');

jest.mock('../services/ReviewAttemptStore', () => ({
  findById: jest.fn(),
}));

jest.mock('../services/AutonomyGateService', () => ({
  reviewApprovalGate: jest.fn(),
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
    AutonomyGateService.reviewApprovalGate.mockResolvedValue({ applies: false });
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
      { source: 'review_harness', attemptId },
      { reviewedSha: null }
    );
    expect(response.body.data.toPhase).toBe('human_approval');
  });

  test('blocks approval when required behavioral QA has not passed', async () => {
    const attemptId = '11111111-1111-4111-8111-111111111111';
    ReviewAttemptStore.findById.mockResolvedValue({
      id: attemptId,
      ticket_id: 42,
      status: 'completed',
      verdict: 'approve',
      reviewed_sha: 'a'.repeat(40),
    });
    const spy = jest.spyOn(QaVerificationService, 'evaluateGate').mockResolvedValue({
      required: true,
      passed: false,
      reason: 'qa_required',
      verdict: null,
      qaId: null,
      headSha: 'a'.repeat(40),
    });

    const response = await approveRequest({ attempt_id: attemptId })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(409);
    expect(response.body.error.code).toBe('QA_GATE_BLOCKED');
    expect(response.body.error.details.reason).toBe('qa_required');
    expect(phaseService.transition).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test('moves the ticket as a human from the JWT identity', async () => {
    const response = await approveRequest().set('Authorization', 'Bearer mock-token');

    expect(response.statusCode).toBe(200);
    expect(phaseService.transition).toHaveBeenCalledWith(
      '42', 'human_approval', 'human', 7,
      { source: 'review_harness', attemptId: null },
      { reviewedSha: null }
    );
    expect(AutonomyGateService.reviewApprovalGate).not.toHaveBeenCalled();
  });

  test('auto-approves a reviewer transition only when the canary gates pass', async () => {
    const attemptId = '11111111-1111-4111-8111-111111111111';
    const reviewedSha = 'a'.repeat(40);
    ReviewAttemptStore.findById.mockResolvedValue({
      id: attemptId,
      ticket_id: 42,
      status: 'completed',
      verdict: 'approve',
      reviewed_sha: reviewedSha,
    });
    AutonomyGateService.reviewApprovalGate.mockResolvedValue({
      applies: true,
      approved: true,
      decision: 'auto_approve',
      reasons: [],
      decisionId: 'decision-1',
      reviewedSha,
    });

    const response = await approveRequest({ attempt_id: attemptId })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(200);
    expect(AutonomyGateService.reviewApprovalGate).toHaveBeenCalledWith(
      '42', { actorType: 'agent', actorId: 3, reviewedSha }
    );
    expect(phaseService.transition).toHaveBeenCalledWith(
      '42', 'human_approval', 'agent', 3,
      {
        source: 'auto_approve',
        attemptId,
        autonomyDecisionId: 'decision-1',
        autonomyDecision: 'auto_approve',
        reviewedSha,
      },
      { reviewedSha }
    );
    expect(response.body.data.autonomy).toEqual({
      decisionId: 'decision-1',
      decision: 'auto_approve',
      reviewedSha,
    });
  });

  test('allows the reviewer transition for an allow decision on auto_merge_low_risk', async () => {
    const attemptId = '11111111-1111-4111-8111-111111111111';
    const reviewedSha = 'b'.repeat(40);
    ReviewAttemptStore.findById.mockResolvedValue({
      id: attemptId,
      ticket_id: 42,
      status: 'completed',
      verdict: 'approve',
      reviewed_sha: reviewedSha,
    });
    AutonomyGateService.reviewApprovalGate.mockResolvedValue({
      applies: true,
      approved: true,
      decision: 'allow',
      reasons: [],
      decisionId: 'decision-2',
      reviewedSha,
    });

    const response = await approveRequest({ attempt_id: attemptId })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(200);
    expect(phaseService.transition).toHaveBeenCalledWith(
      '42', 'human_approval', 'agent', 3,
      expect.objectContaining({
        source: 'auto_approve',
        autonomyDecision: 'allow',
        autonomyDecisionId: 'decision-2',
      }),
      { reviewedSha }
    );
  });

  test('blocks the reviewer transition when a canary key denies auto-approval', async () => {
    const attemptId = '11111111-1111-4111-8111-111111111111';
    ReviewAttemptStore.findById.mockResolvedValue({
      id: attemptId,
      ticket_id: 42,
      status: 'completed',
      verdict: 'approve',
    });
    AutonomyGateService.reviewApprovalGate.mockResolvedValue({
      applies: true,
      approved: false,
      decision: 'human',
      reasons: [{
        code: 'canary_not_enabled',
        message: 'mode auto_approve is disabled by the rollout stage, allowlist or evidence gate',
      }],
      decisionId: 'decision-3',
      reviewedSha: 'a'.repeat(40),
    });

    const response = await approveRequest({ attempt_id: attemptId })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(409);
    expect(response.body.error.code).toBe('CANARY_NOT_ENABLED');
    expect(response.body.error.details).toMatchObject({
      decision: 'human',
      reasons: [expect.objectContaining({ code: 'canary_not_enabled' })],
    });
    expect(phaseService.transition).not.toHaveBeenCalled();
  });

  test('blocks the reviewer transition when a deterministic gate downgrades', async () => {
    const attemptId = '11111111-1111-4111-8111-111111111111';
    ReviewAttemptStore.findById.mockResolvedValue({
      id: attemptId,
      ticket_id: 42,
      status: 'completed',
      verdict: 'approve',
    });
    AutonomyGateService.reviewApprovalGate.mockResolvedValue({
      applies: true,
      approved: false,
      decision: 'downgraded',
      reasons: [{ code: 'tests_missing', message: 'The diff adds or modifies no test files' }],
      decisionId: 'decision-4',
      reviewedSha: 'a'.repeat(40),
    });

    const response = await approveRequest({ attempt_id: attemptId })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(409);
    expect(response.body.error.code).toBe('AUTO_APPROVE_BLOCKED');
    expect(response.body.error.details).toMatchObject({
      decision: 'downgraded',
      reasons: [expect.objectContaining({ code: 'tests_missing' })],
    });
    expect(phaseService.transition).not.toHaveBeenCalled();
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
      { source: 'review_harness', attemptId },
      { reviewedSha: null }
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
