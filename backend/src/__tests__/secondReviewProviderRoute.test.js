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
  providerConfig: jest.fn(),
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

describe('POST /tickets/:id/review/second-pass/provider-config', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReviewerRuntime();
    SecondReviewService.providerConfig.mockResolvedValue({
      provider: 'openai',
      model: 'gpt-second',
      baseUrl: 'https://api.openai.com',
      maxTokens: 8192,
      effort: 'high',
      apiKey: 'second-provider-secret',
    });
  });

  test('returns the backend-owned second-pass credential with no-store', async () => {
    const response = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/review/second-pass/provider-config`)
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3')
      .send({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data).toMatchObject({
      provider: 'openai',
      model: 'gpt-second',
      apiKey: 'second-provider-secret',
    });
    expect(SecondReviewService.providerConfig).toHaveBeenCalledWith(
      TICKET_ID,
      ATTEMPT_ID,
      { runtimeId: 3 }
    );
  });

  test('requires a parent attempt id', async () => {
    const response = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/review/second-pass/provider-config`)
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3')
      .send({});

    expect(response.statusCode).toBe(400);
    expect(SecondReviewService.providerConfig).not.toHaveBeenCalled();
  });

  test('propagates an unavailable provider error with its code', async () => {
    const { NotFoundError } = require('../errors/HttpError');
    const error = new NotFoundError('No matching reviewer provider model');
    error.code = 'SECOND_PROVIDER_UNAVAILABLE';
    SecondReviewService.providerConfig.mockRejectedValue(error);

    const response = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/review/second-pass/provider-config`)
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3')
      .send({ parentAttemptId: ATTEMPT_ID });

    expect(response.statusCode).toBe(404);
    expect(response.body.error.code).toBe('SECOND_PROVIDER_UNAVAILABLE');
  });
});
