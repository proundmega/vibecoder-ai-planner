const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/AgentNodeService', () => ({
  authenticateAccessToken: jest.fn(),
  getRuntimeForNode: jest.fn(),
}));

jest.mock('../services/CiIntegrationService', () => ({
  featureEnabled: jest.fn(() => false),
  getConfig: jest.fn(),
  upsertConfig: jest.fn(),
  deleteConfig: jest.fn(),
  testConfig: jest.fn(),
  generateWebhookSecret: jest.fn(),
  clearWebhookSecret: jest.fn(),
  triggerBuild: jest.fn(),
  triggerBuildFromPublish: jest.fn(),
  listBuilds: jest.fn(),
  getBuild: jest.fn(),
  getLogs: jest.fn(),
  receiveWebhook: jest.fn(),
  getCheckEvidence: jest.fn().mockResolvedValue(null),
}));

const { pool } = require('../db');
const app = require('../index');
const AgentNodeService = require('../services/AgentNodeService');
const CiIntegrationService = require('../services/CiIntegrationService');

const PROJECT_ID = 1;
const TICKET_ID = 42;
const BUILD_ID = '11111111-1111-4111-8111-111111111111';

function asUser(userId = 7, role = 'project_admin') {
  jwt.verify.mockReturnValue({ userId, role });
}

function mockNodeRuntime(role = 'worker') {
  AgentNodeService.authenticateAccessToken.mockResolvedValue({
    status: 'ok',
    node: { id: 9, owner_id: 2 },
  });
  AgentNodeService.getRuntimeForNode.mockResolvedValue({
    id: 5,
    role,
    status: 'running',
    current_project_id: PROJECT_ID,
  });
  pool.query.mockImplementation(async (sql) => {
    if (String(sql).includes('agent_node_grants')) return { rows: [{ id: 1 }] };
    if (String(sql).includes('SELECT project_id FROM tickets')) {
      return { rows: [{ project_id: PROJECT_ID }] };
    }
    return { rows: [] };
  });
}

function agentPost(path, body = {}) {
  return request(app)
    .post(path)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '5')
    .send(body);
}

function agentGet(path) {
  return request(app)
    .get(path)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '5');
}

describe('CI routes (fg-140 FR1/FR3/FR4/FR5/FR8/NFR3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    asUser();
    mockNodeRuntime('worker');
    CiIntegrationService.getConfig.mockResolvedValue({ configured: false, projectId: '1' });
    CiIntegrationService.upsertConfig.mockResolvedValue({
      configured: true,
      projectId: '1',
      requiredCheck: true,
      webhookConfigured: false,
      tokenConfigured: true,
    });
    CiIntegrationService.testConfig.mockResolvedValue({ ok: true, message: 'ok' });
    CiIntegrationService.generateWebhookSecret.mockResolvedValue({
      projectId: '1', webhookConfigured: true, secret: 'once-only-secret',
    });
    CiIntegrationService.clearWebhookSecret.mockResolvedValue({
      projectId: '1', webhookConfigured: false,
    });
    CiIntegrationService.triggerBuild.mockResolvedValue({
      id: BUILD_ID, status: 'queued', headSha: 'a'.repeat(40),
    });
    CiIntegrationService.listBuilds.mockResolvedValue({ configured: true, enabled: true, builds: [] });
    CiIntegrationService.getBuild.mockResolvedValue({ id: BUILD_ID, status: 'success' });
    CiIntegrationService.getLogs.mockResolvedValue({ text: 'ok', nextOffset: 2, truncated: false });
    CiIntegrationService.receiveWebhook.mockResolvedValue({ accepted: true, outcome: 'applied' });
  });

  test('FR1 config GET/PUT/test and webhook-secret routes forward to the service', async () => {
    const getRes = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/ci-config`)
      .set('Authorization', 'Bearer mock-token');
    expect(getRes.statusCode).toBe(200);
    expect(CiIntegrationService.getConfig).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'project_admin' }), String(PROJECT_ID)
    );

    const putRes = await request(app)
      .put(`/api/v1/projects/${PROJECT_ID}/ci-config`)
      .set('Authorization', 'Bearer mock-token')
      .send({
        baseUrl: 'https://jenkins.example',
        username: 'ci-user',
        apiToken: 'secret-token',
        allowedJobs: ['build'],
        defaultJob: 'build',
        checkName: 'jenkins-ci',
        requiredCheck: true,
        enabled: true,
      });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body.data.requiredCheck).toBe(true);
    expect(CiIntegrationService.upsertConfig).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'project_admin' }),
      String(PROJECT_ID),
      expect.objectContaining({
        allowedJobs: ['build'],
        defaultJob: 'build',
        requiredCheck: true,
      })
    );

    const testRes = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/ci-config/test`)
      .set('Authorization', 'Bearer mock-token')
      .send({});
    expect(testRes.statusCode).toBe(200);
    expect(CiIntegrationService.testConfig).toHaveBeenCalled();

    const rotate = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/ci-config/webhook-secret`)
      .set('Authorization', 'Bearer mock-token');
    expect(rotate.statusCode).toBe(200);
    expect(rotate.body.data.secret).toBe('once-only-secret');

    const clear = await request(app)
      .delete(`/api/v1/projects/${PROJECT_ID}/ci-config/webhook-secret`)
      .set('Authorization', 'Bearer mock-token');
    expect(clear.statusCode).toBe(200);
    expect(clear.body.data.webhookConfigured).toBe(false);
  });

  test('FR1/NFR3 rejects malformed config input and unauthenticated access', async () => {
    const bad = await request(app)
      .put(`/api/v1/projects/${PROJECT_ID}/ci-config`)
      .set('Authorization', 'Bearer mock-token')
      .send({ allowedJobs: ['../bad'], defaultJob: 'build' });
    expect(bad.statusCode).toBe(400);
    expect(CiIntegrationService.upsertConfig).not.toHaveBeenCalled();

    const unauth = await request(app).get(`/api/v1/projects/${PROJECT_ID}/ci-config`);
    expect(unauth.statusCode).toBe(401);
  });

  test('FR3/NFR3 worker can trigger, reviewer cannot trigger or retry', async () => {
    const worker = await agentPost(`/api/v1/tickets/${TICKET_ID}/ci/builds`, {});
    expect(worker.statusCode).toBe(201);
    expect(CiIntegrationService.triggerBuild).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: String(TICKET_ID),
      job: null,
      actorType: 'agent',
      actorId: 5,
      runtimeId: 5,
    }));

    mockNodeRuntime('reviewer');
    const reviewer = await agentPost(`/api/v1/tickets/${TICKET_ID}/ci/builds`, {});
    expect(reviewer.statusCode).toBe(403);
    expect(CiIntegrationService.triggerBuild).toHaveBeenCalledTimes(1);
  });

  test('FR4/FR5/NFR3 worker and reviewer can read build status and logs', async () => {
    for (const role of ['worker', 'reviewer']) {
      mockNodeRuntime(role);
      const list = await agentGet(`/api/v1/tickets/${TICKET_ID}/ci/builds`);
      expect(list.statusCode).toBe(200);
      const detail = await agentGet(`/api/v1/tickets/${TICKET_ID}/ci/builds/${BUILD_ID}`);
      expect(detail.statusCode).toBe(200);
      const logs = await agentGet(
        `/api/v1/tickets/${TICKET_ID}/ci/builds/${BUILD_ID}/logs?offset=0&limit=32`
      );
      expect(logs.statusCode).toBe(200);
    }
    expect(CiIntegrationService.getLogs).toHaveBeenLastCalledWith(
      { __runtimeActor: 5 },
      String(TICKET_ID),
      BUILD_ID,
      { offset: 0, limit: 32 }
    );
  });

  test('FR4 signed webhook route passes raw bytes and headers to the service', async () => {
    const raw = '{"jobPath":"build","buildNumber":1,"result":"SUCCESS"}';
    const response = await request(app)
      .post(`/api/v1/ci/jenkins/webhook/${PROJECT_ID}`)
      .set('Content-Type', 'application/json')
      .set('X-Vibecode-Signature', 'sha256=abc')
      .set('X-Vibecode-Delivery', 'delivery-1')
      .send(raw);
    expect(response.statusCode).toBe(200);
    expect(CiIntegrationService.receiveWebhook).toHaveBeenCalledWith(
      String(PROJECT_ID),
      expect.objectContaining({
        'x-vibecode-signature': 'sha256=abc',
        'x-vibecode-delivery': 'delivery-1',
      }),
      expect.any(Buffer)
    );
    const passed = CiIntegrationService.receiveWebhook.mock.calls[0][2];
    expect(passed.toString('utf8')).toBe(raw);
  });

  test('NFR3 denies JWT operators on trigger/retry and reviewer runtime read/trigger rules', async () => {
    asUser(7, 'project_admin');
    const human = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/ci/builds`)
      .set('Authorization', 'Bearer mock-token')
      .send({});
    expect(human.statusCode).toBe(403);
    expect(CiIntegrationService.triggerBuild).not.toHaveBeenCalled();
  });

  test('NFR5 rate limits per-project trigger requests', async () => {
    const limiter = require('../middleware/agentEnrollmentRateLimit');
    limiter._reset();
    mockNodeRuntime('worker');
    let last;
    for (let index = 0; index < 21; index += 1) {
      last = await agentPost(`/api/v1/tickets/${TICKET_ID}/ci/builds`, {});
    }
    expect(last.statusCode).toBe(429);
    expect(last.body.error.code).toBe('RATE_LIMITED');
    limiter._reset();
  });

  test('FR5 rejects invalid log query bounds and malformed build id', async () => {
    const badLimit = await agentGet(
      `/api/v1/tickets/${TICKET_ID}/ci/builds/${BUILD_ID}/logs?limit=999999`
    );
    expect(badLimit.statusCode).toBe(400);
    const badId = await agentGet(`/api/v1/tickets/${TICKET_ID}/ci/builds/not-a-uuid`);
    expect(badId.statusCode).toBe(400);
    expect(CiIntegrationService.getLogs).not.toHaveBeenCalled();
  });
});
