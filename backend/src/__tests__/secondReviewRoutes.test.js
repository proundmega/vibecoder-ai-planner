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
  aggregate: jest.fn(),
  recordEvent: jest.fn(),
  listEvents: jest.fn(),
}));

const TICKET_ID = '42';
const PRIMARY_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_ID = '22222222-2222-4222-8222-222222222222';
const SHA = 'a'.repeat(40);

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
    if (sql.includes('SELECT id FROM tickets')) {
      return Promise.resolve({ rows: [{ id: 42 }] });
    }
    if (sql.includes('FROM agent_node_grants')) {
      return Promise.resolve({ rows: [{ id: 1 }] });
    }
    return Promise.resolve({ rows: [] });
  });
}

function eventRequest(body) {
  return request(app)
    .post(`/api/v1/tickets/${TICKET_ID}/review/pass-events`)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '3')
    .send(body);
}

describe('fg-47 second review routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReviewerRuntime();
    SecondReviewService.aggregate.mockResolvedValue({
      findings: [], decision: { block: false, escalate: false, mode: 'advisory' },
    });
    SecondReviewService.recordEvent.mockResolvedValue({ id: 'event-1' });
    SecondReviewService.listEvents.mockResolvedValue([{ id: 'event-1' }]);
  });

  test('aggregates the two passes', async () => {
    const response = await request(app)
      .get(`/api/v1/tickets/${TICKET_ID}/review/passes/aggregate`)
      .query({ primaryAttemptId: PRIMARY_ID, secondAttemptId: SECOND_ID })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(200);
    expect(SecondReviewService.aggregate).toHaveBeenCalledWith(TICKET_ID, {
      primaryAttemptId: PRIMARY_ID,
      secondAttemptId: SECOND_ID,
    });
  });

  test('records a second-pass lifecycle event', async () => {
    const response = await eventRequest({
      attemptId: SECOND_ID,
      parentAttemptId: PRIMARY_ID,
      reviewedSha: SHA,
      reviewPass: 'second',
      event: 'started',
      provider: 'opencode-go',
      model: 'other-model',
    });

    expect(response.statusCode).toBe(201);
    expect(SecondReviewService.recordEvent).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({ attemptId: SECOND_ID, event: 'started' })
    );
  });

  test('records a skipped event without an attempt id', async () => {
    const response = await eventRequest({
      parentAttemptId: PRIMARY_ID,
      reviewedSha: SHA,
      reviewPass: 'second',
      event: 'skipped',
      reason: 'provider_unavailable',
    });

    expect(response.statusCode).toBe(201);
    expect(SecondReviewService.recordEvent).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({
        parentAttemptId: PRIMARY_ID,
        event: 'skipped',
      })
    );
    expect(SecondReviewService.recordEvent.mock.calls[0][1].attemptId).toBeUndefined();
  });

  test('rejects an agent-forged selected event before the service call', async () => {
    const response = await eventRequest({
      attemptId: PRIMARY_ID,
      reviewedSha: SHA,
      reviewPass: 'second',
      event: 'selected',
    });

    expect(response.statusCode).toBe(400);
    expect(SecondReviewService.recordEvent).not.toHaveBeenCalled();
  });

  test('rejects an unknown pass event before the service call', async () => {
    const response = await eventRequest({
      attemptId: SECOND_ID,
      reviewedSha: SHA,
      event: 'ship_it',
    });

    expect(response.statusCode).toBe(400);
    expect(SecondReviewService.recordEvent).not.toHaveBeenCalled();
  });

  test('lists pass events with an optional SHA', async () => {
    const response = await request(app)
      .get(`/api/v1/tickets/${TICKET_ID}/review/pass-events`)
      .query({ sha: SHA, limit: 10 })
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(200);
    expect(SecondReviewService.listEvents).toHaveBeenCalledWith(
      TICKET_ID,
      { sha: SHA, limit: '10' }
    );
  });
});
