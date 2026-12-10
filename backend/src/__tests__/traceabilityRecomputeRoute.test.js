const request = require('supertest');

jest.mock('../db', () => {
  const pool = {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  };
  return { pool };
});

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn().mockReturnValue({ userId: 7, id: 7, email: 'user@test.com', role: 'project_admin' }),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

const { pool } = require('../db');
const app = require('../index');

const REQUIREMENTS = `
| ID | Requirement | Acceptance |
|---|---|---|
| FR1 | Reset password | A token resets the password |
`;

beforeEach(() => {
  jest.clearAllMocks();
  pool.query.mockImplementation(sql => {
    if (String(sql).includes('FROM ticket_planning')) {
      return Promise.resolve({
        rows: [{ file_key: '01_ARCHITECT_REQUIREMENT.md', content: REQUIREMENTS }],
      });
    }
    return Promise.resolve({ rows: [] });
  });
});

function computedEventCalls() {
  return pool.query.mock.calls.filter(call =>
    String(call[0]).includes('INSERT INTO ticket_requirement_trace_events') &&
    call[1] &&
    call[1][1] === 'computed'
  );
}

describe('POST /tickets/:id/traceability/recompute auth', () => {
  test('an agent API key recomputes and is recorded as actor_type=agent', async () => {
    const res = await request(app)
      .post('/api/v1/tickets/42/traceability/recompute')
      .set('X-API-Key', 'test-agent')
      .send({ sha: 'abc1234', runId: 'run-1' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const events = computedEventCalls();
    expect(events).toHaveLength(1);
    // params: [ticketId, action, runId, evidenceSha, actorType, actorUserId, actorAgentId, detail]
    expect(events[0][1][4]).toBe('agent');
    expect(events[0][1][5]).toBeNull();
    expect(events[0][1][6]).toBe(1);
  });

  test('a human JWT is rejected while the break-glass flag is off', async () => {
    delete process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE;

    const res = await request(app)
      .post('/api/v1/tickets/42/traceability/recompute')
      .set('Authorization', 'Bearer user-token')
      .send({ sha: 'abc1234' });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(computedEventCalls()).toHaveLength(0);
  });

  test('a human JWT recomputes when TRACEABILITY_ALLOW_HUMAN_RECOMPUTE=true', async () => {
    const original = process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE;
    process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE = 'true';
    try {
      const res = await request(app)
        .post('/api/v1/tickets/42/traceability/recompute')
        .set('Authorization', 'Bearer user-token')
        .send({ sha: 'abc1234' });

      expect(res.status).toBe(200);
      const events = computedEventCalls();
      expect(events).toHaveLength(1);
      expect(events[0][1][4]).toBe('user');
      expect(events[0][1][5]).toBe(7);
    } finally {
      if (original === undefined) delete process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE;
      else process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE = original;
    }
  });

  test('missing credentials are rejected', async () => {
    const res = await request(app)
      .post('/api/v1/tickets/42/traceability/recompute')
      .send({ sha: 'abc1234' });

    expect(res.status).toBe(401);
  });
});
