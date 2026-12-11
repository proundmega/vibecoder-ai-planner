const request = require('supertest');
const app = require('../index');
const { pool, transaction } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const ReviewAttemptStore = require('../services/ReviewAttemptStore');
const ReviewFindingStore = require('../services/ReviewFindingStore');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('../services/ReviewAttemptStore', () => ({
  begin: jest.fn(),
  complete: jest.fn(),
  fail: jest.fn(),
  findById: jest.fn(),
  lockAttempt: jest.fn(),
}));

jest.mock('../services/ReviewFindingStore', () => ({
  replaceForAttempt: jest.fn(),
  listForAttempt: jest.fn(),
}));

const TICKET_ID = '42';
const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111';
const SHA = 'a'.repeat(40);

function attempt(overrides = {}) {
  return {
    id: ATTEMPT_ID,
    ticket_id: Number(TICKET_ID),
    reviewed_sha: SHA,
    status: 'started',
    review_pass: 'primary',
    verdict: null,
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
    if (sql.includes('SELECT id FROM tickets')) {
      return Promise.resolve({ rows: [{ id: 42 }] });
    }
    if (sql.includes('FROM agent_node_grants')) {
      return Promise.resolve({ rows: [{ id: 1 }] });
    }
    return Promise.resolve({ rows: [] });
  });
}

function startRequest(body) {
  return request(app)
    .post(`/api/v1/tickets/${TICKET_ID}/review/attempts`)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '3')
    .send(body);
}

function completeRequest(body) {
  return request(app)
    .post(`/api/v1/tickets/${TICKET_ID}/review/attempts/${ATTEMPT_ID}/complete`)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '3')
    .send(body);
}

describe('reviewer attempt routes', () => {
  const client = { query: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    mockReviewerRuntime();
    ReviewFindingStore.listForAttempt.mockResolvedValue([]);
    transaction.mockImplementation((fn) => fn(client));
  });

  describe('POST /tickets/:id/review/attempts', () => {
    test('reuses the open attempt for the same SHA', async () => {
      const open = attempt();
      ReviewAttemptStore.begin.mockResolvedValue({
        attempt: open, completed: false, reused: true,
      });

      const response = await startRequest({ reviewedSha: SHA });

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toMatchObject({ reused: true, completed: false });
      expect(ReviewAttemptStore.begin).toHaveBeenCalledWith(
        expect.objectContaining({ ticketId: TICKET_ID, reviewedSha: SHA, reviewPass: 'primary' })
      );
    });

    test('reports a completed attempt instead of starting a new review', async () => {
      const completed = attempt({ status: 'completed', verdict: 'approve' });
      ReviewAttemptStore.begin.mockResolvedValue({
        attempt: completed, completed: true, reused: true,
      });

      const response = await startRequest({ reviewedSha: SHA });

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toMatchObject({ completed: true });
      expect(response.body.data.attempt.id).toBe(ATTEMPT_ID);
    });

    test('starts an attempt when none is open', async () => {
      const started = attempt();
      ReviewAttemptStore.begin.mockResolvedValue({
        attempt: started, completed: false, reused: false,
      });

      const response = await startRequest({ reviewedSha: SHA, model: 'beam-free' });

      expect(response.statusCode).toBe(200);
      expect(ReviewAttemptStore.begin).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'beam-free', reviewedSha: SHA })
      );
      expect(response.body.data).toMatchObject({ completed: false, reused: false });
    });

    test('rejects an invalid SHA before any store call', async () => {
      const response = await startRequest({ reviewedSha: 'nope' });

      expect(response.statusCode).toBe(400);
      expect(ReviewAttemptStore.begin).not.toHaveBeenCalled();
    });

    test('returns 404 when the ticket does not exist', async () => {
      pool.query.mockImplementation((sql) => {
        if (sql.includes('SELECT project_id FROM tickets')) {
          return Promise.resolve({ rows: [{ project_id: 5 }] });
        }
        if (sql.includes('SELECT id FROM tickets')) {
          return Promise.resolve({ rows: [] });
        }
        if (sql.includes('FROM agent_node_grants')) {
          return Promise.resolve({ rows: [{ id: 1 }] });
        }
        return Promise.resolve({ rows: [] });
      });

      const response = await startRequest({ reviewedSha: SHA });

      expect(response.statusCode).toBe(404);
      expect(ReviewAttemptStore.begin).not.toHaveBeenCalled();
    });
  });

  describe('POST /tickets/:id/review/attempts/:attemptId/complete', () => {
    test('stores findings then completes the attempt', async () => {
      const completed = attempt({ status: 'completed', verdict: 'request_changes' });
      ReviewAttemptStore.findById.mockResolvedValue(attempt());
      ReviewAttemptStore.complete.mockResolvedValue(completed);
      ReviewFindingStore.listForAttempt.mockResolvedValue([
        { finding_key: 'src/a.js:1', severity: 'warning' },
      ]);
      const findings = [
        {
          findingKey: 'src/a.js:1',
          severity: 'warning',
          file: 'src/a.js',
          line: 1,
          message: 'Drops the error',
        },
      ];

      const response = await completeRequest({
        verdict: 'request_changes',
        findings,
        githubReviewId: 99,
      });

      expect(response.statusCode).toBe(200);
      expect(ReviewFindingStore.replaceForAttempt).toHaveBeenCalledWith(ATTEMPT_ID, findings, client);
      expect(ReviewAttemptStore.complete).toHaveBeenCalledWith(
        ATTEMPT_ID,
        expect.objectContaining({ verdict: 'request_changes', githubReviewId: 99 }),
        client
      );
      expect(ReviewAttemptStore.lockAttempt).toHaveBeenCalledWith(
        42, SHA, 'primary', client);
      expect(ReviewAttemptStore.findById).toHaveBeenCalledWith(
        ATTEMPT_ID, client, { forUpdate: true });
      expect(response.body.data.idempotent).toBe(false);
    });

    test('is idempotent for an already completed attempt and keeps its findings', async () => {
      ReviewAttemptStore.findById.mockResolvedValue(attempt({ status: 'completed' }));

      const response = await completeRequest({
        verdict: 'approve',
        findings: [{ findingKey: 'k', severity: 'info', message: 'm' }],
      });

      expect(response.statusCode).toBe(200);
      expect(response.body.data.idempotent).toBe(true);
      expect(ReviewFindingStore.replaceForAttempt).not.toHaveBeenCalled();
      expect(ReviewAttemptStore.complete).not.toHaveBeenCalled();
    });

    test('rejects an attempt that belongs to another ticket', async () => {
      ReviewAttemptStore.findById.mockResolvedValue(attempt({ ticket_id: 99 }));

      const response = await completeRequest({ verdict: 'approve' });

      expect(response.statusCode).toBe(404);
      expect(ReviewAttemptStore.complete).not.toHaveBeenCalled();
    });

    test('rejects an unknown verdict before loading the attempt', async () => {
      const response = await completeRequest({ verdict: 'ship_it' });

      expect(response.statusCode).toBe(400);
      expect(ReviewAttemptStore.findById).not.toHaveBeenCalled();
    });
  });

  describe('POST /tickets/:id/review/attempts/:attemptId/fail', () => {
    test('marks an open attempt failed with the reason', async () => {
      ReviewAttemptStore.findById.mockResolvedValue(attempt());
      ReviewAttemptStore.fail.mockResolvedValue(attempt({ status: 'failed' }));

      const response = await request(app)
        .post(`/api/v1/tickets/${TICKET_ID}/review/attempts/${ATTEMPT_ID}/fail`)
        .set('X-API-Key', 'at_valid')
        .set('X-Agent-Runtime', '3')
        .send({ reason: 'verification command failed' });

      expect(response.statusCode).toBe(200);
      expect(ReviewAttemptStore.fail).toHaveBeenCalledWith(
        ATTEMPT_ID,
        'verification command failed'
      );
    });

    test('refuses to fail a completed attempt', async () => {
      ReviewAttemptStore.findById.mockResolvedValue(attempt({ status: 'completed' }));

      const response = await request(app)
        .post(`/api/v1/tickets/${TICKET_ID}/review/attempts/${ATTEMPT_ID}/fail`)
        .set('X-API-Key', 'at_valid')
        .set('X-Agent-Runtime', '3')
        .send({ reason: 'too late' });

      expect(response.statusCode).toBe(409);
      expect(ReviewAttemptStore.fail).not.toHaveBeenCalled();
    });
  });

  describe('GET /tickets/:id/review/attempts/:attemptId', () => {
    test('returns the attempt and findings', async () => {
      ReviewAttemptStore.findById.mockResolvedValue(attempt());
      ReviewFindingStore.listForAttempt.mockResolvedValue([{ finding_key: 'k' }]);

      const response = await request(app)
        .get(`/api/v1/tickets/${TICKET_ID}/review/attempts/${ATTEMPT_ID}`)
        .set('X-API-Key', 'at_valid')
        .set('X-Agent-Runtime', '3');

      expect(response.statusCode).toBe(200);
      expect(response.body.data.findings).toEqual([{ finding_key: 'k' }]);
    });

    test('rejects a malformed attempt id', async () => {
      const response = await request(app)
        .get(`/api/v1/tickets/${TICKET_ID}/review/attempts/not-a-uuid`)
        .set('X-API-Key', 'at_valid')
        .set('X-Agent-Runtime', '3');

      expect(response.statusCode).toBe(400);
      expect(ReviewAttemptStore.findById).not.toHaveBeenCalled();
    });
  });
});
