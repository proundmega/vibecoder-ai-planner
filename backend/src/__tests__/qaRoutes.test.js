const request = require('supertest');
const app = require('../index');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    verifyToken: (req, res, next) => {
      if (!req.headers.authorization) {
        return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Missing token' } });
      }
      req.user = { userId: 7, id: 7, role: 'member' };
      return next();
    },
    verifyTokenOrAgent: (req, res, next) => {
      if (req.headers.authorization) {
        req.user = { userId: 7, id: 7, role: 'member' };
        return next();
      }
      if (!req.headers['x-api-key']) {
        return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Missing authentication token' } });
      }
      const projectId = Number(req.headers['x-agent-project'] || 5);
      req.agent = { id: 3, owner_id: 7, project_id: projectId, _node: true, _nodeRecord: { id: 12 } };
      req.node = { id: 12 };
      req.runtime = {
        id: 3,
        role: req.headers['x-agent-role'] || 'reviewer',
        status: req.headers['x-agent-status'] || 'running',
        current_project_id: projectId,
      };
      return next();
    },
  };
});

jest.mock('../middleware/humanActor', () => ({
  requireHumanProjectMembership: (req, res, next) => next(),
  requireHumanStatusPermission: (req, res, next) => next(),
}));

jest.mock('../services/PermissionService', () => ({
  hasPermission: jest.fn().mockResolvedValue(true),
  hasAnyPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/QaVerificationService', () => ({
  getLatestForTicket: jest.fn(),
  rerun: jest.fn(),
  claimNext: jest.fn(),
  heartbeat: jest.fn(),
  complete: jest.fn(),
  fail: jest.fn(),
  evaluateGate: jest.fn(),
}));

const { pool } = require('../db');
const QaVerificationService = require('../services/QaVerificationService');

const QA_ID = '33333333-3333-4333-8333-333333333333';
const SAMPLE = {
  id: QA_ID, projectId: 5, ticketId: 42, headSha: 'a'.repeat(40),
  status: 'completed', verdict: 'pass', summary: 'works', evidence: {},
};

function jwtAuth() {
  return { Authorization: 'Bearer mock-token' };
}

function agentHeaders(overrides = {}) {
  return {
    'X-API-Key': 'at_valid',
    'X-Agent-Runtime': '3',
    'X-Agent-Project': '5',
    ...overrides,
  };
}

function setupDb({
  grants = true,
  qa = { project_id: 5, ticket_id: 42 },
} = {}) {
  pool.query.mockImplementation((sql) => {
    if (sql.includes('FROM agent_node_grants')) {
      return Promise.resolve({ rows: grants ? [{ id: 1 }] : [] });
    }
    if (sql.includes('FROM qa_verifications WHERE id = $1')) {
      return Promise.resolve({ rows: qa ? [qa] : [] });
    }
    return Promise.resolve({ rows: [] });
  });
}

describe('fg-159 QA routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setupDb();
    QaVerificationService.getLatestForTicket.mockResolvedValue(SAMPLE);
    QaVerificationService.rerun.mockResolvedValue({ ...SAMPLE, status: 'queued', verdict: null });
    QaVerificationService.claimNext.mockResolvedValue({ ...SAMPLE, status: 'claimed' });
    QaVerificationService.heartbeat.mockResolvedValue({ ...SAMPLE, leaseExpiresAt: '2026-12-29T12:00:00Z' });
    QaVerificationService.complete.mockResolvedValue(SAMPLE);
    QaVerificationService.fail.mockResolvedValue({ ...SAMPLE, status: 'failed', verdict: 'error' });
  });

  test('human GET reads the latest QA row', async () => {
    const response = await request(app)
      .get('/api/v1/tickets/42/qa')
      .set(jwtAuth());

    expect(response.statusCode).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toEqual(SAMPLE);
    expect(QaVerificationService.getLatestForTicket).toHaveBeenCalledWith('42');
  });

  test('human rerun queues QA for the ticket', async () => {
    const response = await request(app)
      .post('/api/v1/tickets/42/qa/rerun')
      .set(jwtAuth())
      .send({});

    expect(response.statusCode).toBe(200);
    expect(response.body.data.status).toBe('queued');
    expect(QaVerificationService.rerun).toHaveBeenCalledWith('42', expect.objectContaining({ userId: 7 }));
  });

  test('agent claim requires a running reviewer with a project grant', async () => {
    const response = await request(app)
      .post('/api/v1/harness/qa/claim')
      .set(agentHeaders())
      .send({ projectId: 5, leaseSeconds: 300 });

    expect(response.statusCode).toBe(200);
    expect(QaVerificationService.claimNext).toHaveBeenCalledWith(5, 3, 300);
    expect(response.body.data.id).toBe(QA_ID);

    QaVerificationService.claimNext.mockResolvedValueOnce(null);
    const empty = await request(app)
      .post('/api/v1/harness/qa/claim')
      .set(agentHeaders())
      .send({ projectId: 5 });
    expect(empty.statusCode).toBe(204);

    const worker = await request(app)
      .post('/api/v1/harness/qa/claim')
      .set(agentHeaders({ 'X-Agent-Role': 'worker' }))
      .send({ projectId: 5 });
    expect(worker.statusCode).toBe(403);

    setupDb({ grants: false });
    const denied = await request(app)
      .post('/api/v1/harness/qa/claim')
      .set(agentHeaders())
      .send({ projectId: 5 });
    expect(denied.statusCode).toBe(403);
    expect(denied.body.error.code).toBe('GRANT_REQUIRED');
  });

  test('agent heartbeat, complete and fail require the job grant and scope the runtime', async () => {
    const beat = await request(app)
      .post(`/api/v1/harness/qa/${QA_ID}/heartbeat`)
      .set(agentHeaders())
      .send({ leaseSeconds: 600 });
    expect(beat.statusCode).toBe(200);
    expect(QaVerificationService.heartbeat).toHaveBeenCalledWith(QA_ID, 3, 600);

    const complete = await request(app)
      .post(`/api/v1/harness/qa/${QA_ID}/complete`)
      .set(agentHeaders())
      .send({ verdict: 'pass', summary: 'ok', evidence: { report: {} } });
    expect(complete.statusCode).toBe(200);
    expect(QaVerificationService.complete).toHaveBeenCalledWith(
      QA_ID, 3, expect.objectContaining({ verdict: 'pass', summary: 'ok' }));

    const fail = await request(app)
      .post(`/api/v1/harness/qa/${QA_ID}/fail`)
      .set(agentHeaders())
      .send({ errorCode: 'setup_failed', summary: 'boom' });
    expect(fail.statusCode).toBe(200);
    expect(QaVerificationService.fail).toHaveBeenCalledWith(
      QA_ID, 3, expect.objectContaining({ errorCode: 'setup_failed' }));

    setupDb({ qa: null });
    const missing = await request(app)
      .post(`/api/v1/harness/qa/${QA_ID}/heartbeat`)
      .set(agentHeaders())
      .send({});
    expect(missing.statusCode).toBe(404);
  });

  test('agent QA routes deny a worker role and missing grant', async () => {
    const worker = await request(app)
      .post(`/api/v1/harness/qa/${QA_ID}/complete`)
      .set(agentHeaders({ 'X-Agent-Role': 'worker' }))
      .send({ verdict: 'pass', summary: 'ok' });
    expect(worker.statusCode).toBe(403);

    setupDb({ grants: false });
    const denied = await request(app)
      .post(`/api/v1/harness/qa/${QA_ID}/complete`)
      .set(agentHeaders())
      .send({ verdict: 'pass', summary: 'ok' });
    expect(denied.statusCode).toBe(403);
    expect(denied.body.error.code).toBe('GRANT_REQUIRED');
    expect(QaVerificationService.complete).not.toHaveBeenCalled();
  });
});
