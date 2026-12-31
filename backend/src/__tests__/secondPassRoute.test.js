const request = require('supertest');
const app = require('../index');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const SecondReviewService = require('../services/SecondReviewService');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('../services/SecondReviewService', () => ({
  decide: jest.fn(),
}));

const TICKET_ID = '42';
const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111';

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

function secondPassRequest(body) {
  return request(app)
    .post(`/api/v1/tickets/${TICKET_ID}/review/second-pass`)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '3')
    .send(body);
}

function decision(overrides = {}) {
  return {
    run: true,
    reason: 'high_risk',
    mode: 'advisory',
    trigger: 'high_risk',
    highRisk: true,
    primaryBlocking: false,
    independent: true,
    fallback: null,
    provider: 'opencode-go',
    model: 'second/model',
    promptVersion: 'v1',
    maxTokens: 120_000,
    maxDurationMinutes: 15,
    primary: { attemptId: ATTEMPT_ID, verdict: 'comment', round: 1 },
    second: null,
    eventId: 'event-1',
    previousFindings: [],
    ...overrides,
  };
}

describe('POST /tickets/:id/review/second-pass', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReviewerRuntime();
    SecondReviewService.decide.mockResolvedValue(decision());
  });

  test('forwards the previous second-pass findings', async () => {
    const finding = {
      severity: 'warning', file: 'src/old.js', line: 4, message: 'Old issue',
    };
    SecondReviewService.decide.mockResolvedValueOnce(
      decision({ previousFindings: [finding] }));

    const response = await secondPassRequest({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.previousFindings).toEqual([finding]);
  });

  test('returns the decision, resolved pass and caps', async () => {
    const response = await secondPassRequest({
      parentAttemptId: ATTEMPT_ID,
      files: ['backend/src/services/auth.js'],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.decision).toMatchObject({
      run: true, status: 'selected', reason: 'high_risk', finalized: false,
    });
    expect(response.body.data.pass).toMatchObject({
      model: 'second/model', independent: true,
    });
    expect(response.body.data.caps).toEqual({
      maxTokens: 120_000, maxDurationMinutes: 15,
    });
    expect(response.body.data.second).toBeNull();
    expect(SecondReviewService.decide).toHaveBeenCalledWith(
      TICKET_ID,
      ATTEMPT_ID,
      expect.objectContaining({
        files: ['backend/src/services/auth.js'],
        disagreement: undefined,
      })
    );
  });

  test('passes the disagreement hint through', async () => {
    await secondPassRequest({ parentAttemptId: ATTEMPT_ID, disagreement: true });

    expect(SecondReviewService.decide).toHaveBeenCalledWith(
      TICKET_ID, ATTEMPT_ID, expect.objectContaining({ disagreement: true }));
  });

  test('returns a no-run/finalized decision without inventing a pass', async () => {
    SecondReviewService.decide.mockResolvedValue(decision({
      run: false,
      finalized: true,
      reason: 'already_finalized',
      mode: 'off',
      second: { attemptId: ATTEMPT_ID, status: 'completed', verdict: 'approve' },
    }));

    const response = await secondPassRequest({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.decision).toMatchObject({
      run: false,
      status: 'skipped',
      finalized: true,
      reason: 'already_finalized',
    });
    expect(response.body.data.skipped).toBe(true);
    expect(response.body.data.pass).toBeNull();
    expect(response.body.data.second).toBeNull();
    expect(response.body.data.previousFindings).toEqual([]);
  });

  test('fg-175 FR2 gates leaked pass/second data on decision.run=false', async () => {
    SecondReviewService.decide.mockResolvedValue(decision({
      run: false,
      reason: 'mode_off',
      mode: 'off',
      provider: 'leaked-provider',
      model: 'leaked-model',
      independent: true,
      previousFindings: [{ severity: 'warning', file: 'a.js', line: 1, message: 'leak' }],
      second: { attemptId: ATTEMPT_ID, status: 'completed', verdict: 'approve' },
    }));

    const response = await secondPassRequest({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.decision.run).toBe(false);
    expect(response.body.data.decision.status).toBe('skipped');
    expect(response.body.data.pass).toBeNull();
    expect(response.body.data.second).toBeNull();
    expect(response.body.data.previousFindings).toEqual([]);
    expect(response.body.data.caps).toEqual({
      maxTokens: 120_000, maxDurationMinutes: 15,
    });
  });

  test('requires a parent attempt id', async () => {
    const response = await secondPassRequest({ files: ['a.js'] });

    expect(response.statusCode).toBe(400);
    expect(SecondReviewService.decide).not.toHaveBeenCalled();
  });

  test('propagates a service conflict', async () => {
    const ConflictError = require('../errors/HttpError').ConflictError;
    SecondReviewService.decide.mockRejectedValue(
      new ConflictError('A completed primary attempt is required for the second pass'));

    const response = await secondPassRequest({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(409);
  });
});
