const request = require('supertest');
const app = require('../index');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn().mockReturnValue({ userId: 'user-1', email: 'user@test.com', role: 'member' }),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

jest.mock('../services/PermissionService', () => ({
  hasPermission: jest.fn().mockResolvedValue(true),
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/HarnessRunService', () => ({
  getRun: jest.fn(),
  forceCleanRestart: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const PermissionService = require('../services/PermissionService');
const HarnessRunService = require('../services/HarnessRunService');
const { ConflictError, NotFoundError } = require('../errors/HttpError');

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const RUN = { id: RUN_ID, ticket_id: 42, project_id: 5, runtime_id: 7, status: 'running' };
const BODY = {
  reason: 'operator stuck reset',
  confirm: true,
  idempotencyKey: 'force-restart-key-0001',
};

describe('Force-clean-restart route (fg-33 FR10 / fg-179 FR3, NFR2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({
      userId: 'user-1', id: 'user-1', email: 'user@test.com', role: 'project_admin',
    });
    PermissionService.hasPermission.mockResolvedValue(true);
    pool.query.mockResolvedValue({
      rows: [{ owner_id: 'user-1', is_member: true }],
    });
    HarnessRunService.getRun.mockResolvedValue(RUN);
    HarnessRunService.forceCleanRestart.mockResolvedValue({
      action: 'force_clean_restart',
      run_id: RUN_ID,
      status: 'failed',
      idempotent_replay: false,
    });
  });

  it('authorizes an operator and returns the restart result', async () => {
    const res = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send(BODY);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.action).toBe('force_clean_restart');
    expect(PermissionService.hasPermission).toHaveBeenCalledWith(
      'project_admin', 'TICKET_UPDATE'
    );
    expect(HarnessRunService.forceCleanRestart).toHaveBeenCalledWith(RUN_ID, {
      reason: BODY.reason,
      confirm: true,
      idempotencyKey: BODY.idempotencyKey,
      actor: { type: 'user', id: 'user-1' },
    });
  });

  it('rejects missing confirmation and invalid validation fields', async () => {
    const noConfirm = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send({ ...BODY, confirm: false });
    expect(noConfirm.statusCode).toBe(400);
    expect(noConfirm.body.error.code).toBe('VALIDATION_ERROR');

    for (const badConfirm of ['true', 1]) {
      const coercedConfirm = await request(app)
        .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
        .set('Authorization', 'Bearer token')
        .send({ ...BODY, confirm: badConfirm });
      expect(coercedConfirm.statusCode).toBe(400);
      expect(coercedConfirm.body.error.code).toBe('VALIDATION_ERROR');
    }

    const shortKey = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send({ ...BODY, idempotencyKey: 'short' });
    expect(shortKey.statusCode).toBe(400);

    const shortReason = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send({ ...BODY, reason: 'no' });
    expect(shortReason.statusCode).toBe(400);

    expect(HarnessRunService.getRun).not.toHaveBeenCalled();
    expect(HarnessRunService.forceCleanRestart).not.toHaveBeenCalled();
  });

  it('rejects agents, legacy user-role callers and missing TICKET_UPDATE', async () => {
    const agent = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('X-API-Key', 'at_agent')
      .send(BODY);
    expect(agent.statusCode).toBe(401);

    jwt.verify.mockReturnValue({ userId: 'u2', role: 'user' });
    const legacyUser = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send(BODY);
    expect(legacyUser.statusCode).toBe(403);

    jwt.verify.mockReturnValue({ userId: 'u3', role: 'member' });
    PermissionService.hasPermission.mockResolvedValue(false);
    const denied = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send(BODY);
    expect(denied.statusCode).toBe(403);
    expect(HarnessRunService.forceCleanRestart).not.toHaveBeenCalled();
  });

  it('rejects a non-member of the run project', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ owner_id: 'someone-else', is_member: false }],
    });
    const res = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send(BODY);
    expect(res.statusCode).toBe(403);
    expect(HarnessRunService.forceCleanRestart).not.toHaveBeenCalled();
  });

  it('allows super_admin without a project membership check', async () => {
    jwt.verify.mockReturnValue({ userId: 'root', role: 'super_admin' });
    const res = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send(BODY);
    expect(res.statusCode).toBe(200);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('maps not-found and conflict failures to their HTTP statuses', async () => {
    HarnessRunService.getRun.mockRejectedValueOnce(new NotFoundError('Harness run not found'));
    const missing = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send(BODY);
    expect(missing.statusCode).toBe(404);

    HarnessRunService.forceCleanRestart.mockRejectedValueOnce(
      new ConflictError('Harness run has already succeeded')
    );
    const conflict = await request(app)
      .post(`/api/v1/harness/runs/${RUN_ID}/force-clean-restart`)
      .set('Authorization', 'Bearer token')
      .send(BODY);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');
  });
});
