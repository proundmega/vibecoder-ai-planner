const request = require('supertest');
const app = require('../index');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const ReviewAttemptStore = require('../services/ReviewAttemptStore');
const ReviewFindingStore = require('../services/ReviewFindingStore');
const SecondReviewPolicy = require('../services/SecondReviewPolicy');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('../services/ReviewAttemptStore', () => ({
  findById: jest.fn(),
}));

jest.mock('../services/ReviewFindingStore', () => ({
  listForAttempt: jest.fn(),
}));

jest.mock('../services/SecondReviewPolicy', () => ({
  decide: jest.fn(),
  resolvePass: jest.fn(),
  config: jest.fn(),
}));

const TICKET_ID = '42';
const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111';

function parentAttempt(overrides = {}) {
  return {
    id: ATTEMPT_ID,
    ticket_id: Number(TICKET_ID),
    status: 'completed',
    review_pass: 'primary',
    provider: 'opencode-go',
    model: 'primary/model',
    verdict: 'comment',
    ...overrides,
  };
}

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

describe('POST /tickets/:id/review/second-pass', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReviewerRuntime();
    ReviewFindingStore.listForAttempt.mockResolvedValue([]);
    SecondReviewPolicy.decide.mockReturnValue({
      run: true,
      mode: 'advisory',
      trigger: 'high_risk',
      reason: 'high_risk',
      highRisk: true,
      primaryBlocking: false,
    });
    SecondReviewPolicy.resolvePass.mockReturnValue({
      provider: 'opencode-go',
      model: 'second/model',
      promptVersion: 'v1',
      independent: true,
      fallback: null,
    });
    SecondReviewPolicy.config.mockReturnValue({
      maxTokens: 120_000,
      maxDurationMinutes: 15,
    });
  });

  test('returns the decision and resolved pass for a completed primary', async () => {
    ReviewAttemptStore.findById.mockResolvedValue(parentAttempt());
    ReviewFindingStore.listForAttempt.mockResolvedValue([
      { severity: 'warning', finding_key: 'k' },
    ]);

    const response = await secondPassRequest({
      parentAttemptId: ATTEMPT_ID,
      files: ['backend/src/services/auth.js'],
    });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.decision).toMatchObject({ run: true, reason: 'high_risk' });
    expect(response.body.data.pass).toMatchObject({
      model: 'second/model',
      independent: true,
    });
    expect(response.body.data.caps).toEqual({ maxTokens: 120_000, maxDurationMinutes: 15 });
    expect(SecondReviewPolicy.decide).toHaveBeenCalledWith({
      files: ['backend/src/services/auth.js'],
      primaryFindings: [{ severity: 'warning', finding_key: 'k' }],
    });
    expect(SecondReviewPolicy.resolvePass).toHaveBeenCalledWith({
      primaryProvider: 'opencode-go',
      primaryModel: 'primary/model',
    });
  });

  test('returns a no-run decision without inventing a pass', async () => {
    ReviewAttemptStore.findById.mockResolvedValue(parentAttempt());
    SecondReviewPolicy.decide.mockReturnValueOnce({
      run: false,
      mode: 'off',
      trigger: 'high_risk',
      reason: 'mode_off',
      highRisk: true,
      primaryBlocking: false,
    });

    const response = await secondPassRequest({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(200);
    expect(response.body.data.decision.run).toBe(false);
    expect(SecondReviewPolicy.resolvePass).toHaveBeenCalled();
  });

  test('rejects an incomplete or non-primary parent', async () => {
    for (const parent of [
      parentAttempt({ status: 'started' }),
      parentAttempt({ review_pass: 'second' }),
    ]) {
      ReviewAttemptStore.findById.mockResolvedValueOnce(parent);

      const response = await secondPassRequest({ parentAttemptId: ATTEMPT_ID });
      expect(response.statusCode).toBe(409);
    }
    expect(SecondReviewPolicy.decide).not.toHaveBeenCalled();
  });

  test('rejects a parent from another ticket', async () => {
    ReviewAttemptStore.findById.mockResolvedValue(parentAttempt({ ticket_id: 99 }));

    const response = await secondPassRequest({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(404);
    expect(SecondReviewPolicy.decide).not.toHaveBeenCalled();
  });

  test('requires a parent attempt id', async () => {
    const response = await secondPassRequest({ files: ['a.js'] });

    expect(response.statusCode).toBe(400);
    expect(ReviewAttemptStore.findById).not.toHaveBeenCalled();
  });
});
