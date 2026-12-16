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
    verifyTokenOrAgent: (req, res, next) => {
      if (req.headers.authorization) {
        return actual.verifyToken(req, res, next);
      }
      if (!req.headers['x-api-key']) {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Missing authentication token' },
        });
      }
      const projectId = Number(req.headers['x-agent-project'] || 5);
      req.agent = {
        id: 3,
        owner_id: 7,
        project_id: projectId,
        _node: true,
        _nodeRecord: { id: 12 },
      };
      req.node = { id: 12 };
      req.runtime = {
        id: 3,
        role: req.headers['x-agent-role'] || 'worker',
        status: req.headers['x-agent-status'] || 'running',
        current_project_id: projectId,
      };
      return next();
    },
  };
});

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
  sign: jest.fn().mockReturnValue('mock-token'),
}));

jest.mock('../services/PermissionService', () => ({
  hasPermission: jest.fn().mockResolvedValue(true),
  hasAnyPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/EvalService', () => ({
  ingestRun: jest.fn(),
  listRuns: jest.fn(),
  getRun: jest.fn(),
  getTrends: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const PermissionService = require('../services/PermissionService');
const EvalService = require('../services/EvalService');
const { ConflictError } = require('../errors/HttpError');

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '5';

function jwtAuth() {
  return { Authorization: 'Bearer mock-token' };
}

function agentPost(path, body, headers = {}) {
  let req = request(app)
    .post(`/api/v1${path}`)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '3');
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body);
}

function validBody(overrides = {}) {
  return {
    runKey: 'run-1',
    configHash: 'cfg-hash-1',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:05:00.000Z',
    tasks: [
      {
        taskId: 'task-a',
        passed: true,
        guardBlocked: false,
        verifyPassed: true,
        costUsd: 0.25,
        tokens: 100,
        durationMs: 1000,
        diff: { files: 1, lines: 10 },
        failureReasons: [],
        logsPath: 'logs/run-1/task-a.log',
      },
    ],
    ...overrides,
  };
}

describe('fg-37 eval routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({
      userId: 'user-1', id: 'user-1', email: 'member@test.com', role: 'member',
    });
    PermissionService.hasPermission.mockResolvedValue(true);
    EvalService.ingestRun.mockResolvedValue({
      run: { id: RUN_ID, projectId: 5, runKey: 'run-1', kind: 'coding' },
      tasks: [{ taskId: 'task-a', passed: true }],
      replayed: false,
    });
    EvalService.listRuns.mockResolvedValue([
      { id: RUN_ID, projectId: 5, runKey: 'run-1', kind: 'coding' },
    ]);
    EvalService.getRun.mockResolvedValue({
      run: { id: RUN_ID, projectId: 5, runKey: 'run-1' },
      tasks: [{ taskId: 'task-a', passed: true }],
      report: { summary: { totalTasks: 1 }, json: {}, markdown: '# Evaluation Report' },
    });
    EvalService.getTrends.mockResolvedValue([
      { id: RUN_ID, runKey: 'run-1', passRate: 1 },
    ]);
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM agent_node_grants')) {
        return Promise.resolve({ rows: [{ id: 1 }] });
      }
      if (sql.includes('FROM projects p')) {
        return Promise.resolve({ rows: [{ owner_id: 1, is_member: true }] });
      }
      return Promise.resolve({ rows: [] });
    });
  });

  describe('POST /projects/:projectId/eval/runs', () => {
    test('fr9_ingestsWithRunningRuntimeAndProjectGrant', async () => {
      const response = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody());

      expect(response.statusCode).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toMatchObject({
        id: RUN_ID,
        runKey: 'run-1',
        replayed: false,
        tasks: [{ taskId: 'task-a', passed: true }],
      });
      expect(EvalService.ingestRun).toHaveBeenCalledWith(
        PROJECT_ID,
        expect.objectContaining({
          runKey: 'run-1',
          kind: 'coding',
          configHash: 'cfg-hash-1',
        })
      );
      const grantQuery = pool.query.mock.calls.find(
        ([sql]) => sql.includes('FROM agent_node_grants'));
      expect(grantQuery[1]).toEqual([12, PROJECT_ID, 'worker']);
    });

    test('fr9_returns200WithReplayedTrueForIdempotentRetry', async () => {
      EvalService.ingestRun.mockResolvedValueOnce({
        run: { id: RUN_ID, projectId: 5, runKey: 'run-1', kind: 'coding' },
        tasks: [{ taskId: 'task-a', passed: true }],
        replayed: true,
      });

      const response = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody());

      expect(response.statusCode).toBe(200);
      expect(response.body.data.replayed).toBe(true);
      expect(response.body.data.id).toBe(RUN_ID);
    });

    test('fr9_rejectsJwtOnlyIngest', async () => {
      const response = await request(app)
        .post(`/api/v1/projects/${PROJECT_ID}/eval/runs`)
        .set(jwtAuth())
        .send(validBody());

      expect(response.statusCode).toBe(403);
      expect(response.body.error.message).toContain('Agent runtime required');
      expect(EvalService.ingestRun).not.toHaveBeenCalled();
    });

    test('fr9_deniesCrossProjectAgentScopeBeforeService', async () => {
      const response = await agentPost(
        '/projects/6/eval/runs', validBody());

      expect(response.statusCode).toBe(403);
      expect(response.body.error.message).toContain('not authorized for this project');
      expect(EvalService.ingestRun).not.toHaveBeenCalled();
    });

    test('fr9_requiresAnActiveProjectGrant', async () => {
      pool.query.mockImplementation((sql) => {
        if (sql.includes('FROM agent_node_grants')) return Promise.resolve({ rows: [] });
        return Promise.resolve({ rows: [] });
      });

      const response = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody());

      expect(response.statusCode).toBe(403);
      expect(response.body.error.code).toBe('GRANT_REQUIRED');
      expect(EvalService.ingestRun).not.toHaveBeenCalled();
    });

    test('fr9_rejectsNonRunningRuntimeAndWrongRole', async () => {
      const stopped = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody(),
        { 'X-Agent-Status': 'stopped' });
      expect(stopped.statusCode).toBe(403);
      expect(stopped.body.error.code).toBe('RUNTIME_INACTIVE');

      const wrongRole = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody(),
        { 'X-Agent-Role': 'merger' });
      expect(wrongRole.statusCode).toBe(403);
      expect(EvalService.ingestRun).not.toHaveBeenCalled();
    });

    test('nfr6_rejectsInvalidBodyAndPathWithValidationErrors', async () => {
      const missingTasks = validBody();
      delete missingTasks.tasks;
      const invalidBody = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, missingTasks);
      expect(invalidBody.statusCode).toBe(400);
      expect(invalidBody.body.error.code).toBe('VALIDATION_ERROR');

      const badKind = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody({ kind: 'bogus' }));
      expect(badKind.statusCode).toBe(400);

      const badPath = await agentPost(
        '/projects/not-a-number/eval/runs', validBody());
      expect(badPath.statusCode).toBe(400);

      const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
      for (const body of [
        validBody({ runKey: secret }),
        validBody({ configHash: secret }),
        validBody({ tasks: [{ taskId: secret, passed: true }] }),
      ]) {
        const credentialShaped = await agentPost(
          `/projects/${PROJECT_ID}/eval/runs`, body);
        expect(credentialShaped.statusCode).toBe(400);
      }
      expect(EvalService.ingestRun).not.toHaveBeenCalled();
    });

    test('nfr3_validationErrorsNeverEchoCredentialShapedValues', async () => {
      const probes = [
        {
          value: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789',
          fragments: ['abcdefghijklmnopqrstuvwxyz0123456789'],
        },
        {
          value: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
          fragments: ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'BEGIN PRIVATE KEY'],
        },
        {
          value: 'password=supersecretvalue123',
          fragments: ['supersecretvalue123', 'password='],
        },
        {
          value: `Bearer ${'Z'.repeat(300)}`,
          fragments: ['Z'.repeat(20)],
        },
      ];
      for (const probe of probes) {
        for (const body of [
          validBody({ runKey: probe.value }),
          validBody({ configHash: probe.value }),
          validBody({ tasks: [{ taskId: probe.value, passed: true }] }),
        ]) {
          const response = await agentPost(
            `/projects/${PROJECT_ID}/eval/runs`, body);
          expect(response.statusCode).toBe(400);
          const serialized = JSON.stringify(response.body);
          for (const fragment of probe.fragments) {
            expect(serialized).not.toContain(fragment);
          }
        }
      }
      expect(EvalService.ingestRun).not.toHaveBeenCalled();
    });

    test('fr9_mapsConflictAndValidationServiceErrorsToHttpStatuses', async () => {
      EvalService.ingestRun.mockRejectedValueOnce(
        Object.assign(new ConflictError('conflict'), { code: 'IDEMPOTENCY_CONFLICT' }));
      const conflict = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody());
      expect(conflict.statusCode).toBe(409);
      expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

      EvalService.ingestRun.mockRejectedValueOnce(
        Object.assign(new ConflictError('duplicate'), { code: 'DUPLICATE_TASK_ID' }));
      const duplicate = await agentPost(
        `/projects/${PROJECT_ID}/eval/runs`, validBody());
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.body.error.code).toBe('DUPLICATE_TASK_ID');
    });
  });

  describe('operator read routes', () => {
    test('fr10_listsRunsWithValidatedQueryForProjectMember', async () => {
      const response = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs?kind=coding&limit=10&offset=2`)
        .set(jwtAuth());

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(EvalService.listRuns).toHaveBeenCalledWith(PROJECT_ID, {
        kind: 'coding',
        limit: 10,
        offset: 2,
      });
    });

    test('fr10_readsRunDetailWithReportAndOrderedTasks', async () => {
      const response = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs/${RUN_ID}`)
        .set(jwtAuth());

      expect(response.statusCode).toBe(200);
      expect(response.body.data.run.id).toBe(RUN_ID);
      expect(response.body.data.tasks[0].taskId).toBe('task-a');
      expect(response.body.data.report.markdown).toContain('# Evaluation Report');
      expect(EvalService.getRun).toHaveBeenCalledWith(PROJECT_ID, RUN_ID);
    });

    test('fr10_readsOrderedTrendPointsForProjectMember', async () => {
      const response = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/trends?kind=adversarial&limit=5`)
        .set(jwtAuth());

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toEqual([
        { id: RUN_ID, runKey: 'run-1', passRate: 1 },
      ]);
      expect(EvalService.getTrends).toHaveBeenCalledWith(PROJECT_ID, {
        kind: 'adversarial',
        limit: 5,
      });
    });

    test('fr10_returns404WhenRunIsOutsideTheProject', async () => {
      const { NotFoundError } = require('../errors/HttpError');
      EvalService.getRun.mockRejectedValueOnce(new NotFoundError('Eval run not found'));

      const response = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs/${RUN_ID}`)
        .set(jwtAuth());

      expect(response.statusCode).toBe(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    });

    test('fr9_deniesNonMembersAndDisallowedRoles', async () => {
      pool.query.mockImplementation((sql) => {
        if (sql.includes('FROM projects p')) {
          return Promise.resolve({ rows: [{ owner_id: 2, is_member: false }] });
        }
        return Promise.resolve({ rows: [] });
      });
      const nonMember = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs`)
        .set(jwtAuth());
      expect(nonMember.statusCode).toBe(403);
      expect(nonMember.body.error.message).toContain('Not a member');
      expect(EvalService.listRuns).not.toHaveBeenCalled();

      jest.clearAllMocks();
      PermissionService.hasPermission.mockResolvedValue(true);
      jwt.verify.mockReturnValue({
        userId: 'user-2', id: 'user-2', email: 'user@test.com', role: 'user',
      });
      const wrongRole = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/trends`)
        .set(jwtAuth());
      expect(wrongRole.statusCode).toBe(403);
      expect(EvalService.getTrends).not.toHaveBeenCalled();
    });

    test('fr9_allowsSuperAdminWithoutMembershipRow', async () => {
      jwt.verify.mockReturnValue({
        userId: 'admin-1', id: 'admin-1', email: 'admin@test.com', role: 'super_admin',
      });
      const response = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs`)
        .set(jwtAuth());
      expect(response.statusCode).toBe(200);
      expect(EvalService.listRuns).toHaveBeenCalled();
    });

    test('fr10_requiresJwtForReads', async () => {
      const response = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs`);
      expect(response.statusCode).toBe(401);
      expect(EvalService.listRuns).not.toHaveBeenCalled();
    });

    test('nfr6_rejectsInvalidReadQueryAndPathParams', async () => {
      const badQuery = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs?limit=101`)
        .set(jwtAuth());
      expect(badQuery.statusCode).toBe(400);

      const badKind = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/trends?kind=invalid`)
        .set(jwtAuth());
      expect(badKind.statusCode).toBe(400);

      const badRunId = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs/not-a-uuid`)
        .set(jwtAuth());
      expect(badRunId.statusCode).toBe(400);

      const badProject = await request(app)
        .get('/api/v1/projects/abc/eval/runs')
        .set(jwtAuth());
      expect(badProject.statusCode).toBe(400);
      expect(EvalService.listRuns).not.toHaveBeenCalled();
      expect(EvalService.getTrends).not.toHaveBeenCalled();
      expect(EvalService.getRun).not.toHaveBeenCalled();
    });

    test('nfr6_failsClosedWhenPermissionOrStorageIsUnavailable', async () => {
      PermissionService.hasPermission.mockResolvedValueOnce(false);
      const forbidden = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs`)
        .set(jwtAuth());
      expect(forbidden.statusCode).toBe(403);

      PermissionService.hasPermission.mockResolvedValue(true);
      EvalService.listRuns.mockRejectedValueOnce(new Error('database unavailable'));
      const failed = await request(app)
        .get(`/api/v1/projects/${PROJECT_ID}/eval/runs`)
        .set(jwtAuth());
      expect(failed.statusCode).toBe(500);
      expect(failed.body.success).toBe(false);

    });
  });
});
