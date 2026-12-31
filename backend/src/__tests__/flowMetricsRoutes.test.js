const request = require('supertest');

const mockAuth = {
  user: { userId: 7, id: 7, role: 'member', email: 'member@test.com' },
  allowed: true,
};

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn((token) => {
    if (token === 'user-token') return mockAuth.user;
    throw new Error('invalid token');
  }),
  sign: jest.fn(() => 'signed'),
}));

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn(() => Promise.resolve(mockAuth.allowed)),
  hasAllPermissions: jest.fn(() => Promise.resolve(mockAuth.allowed)),
  hasPermission: jest.fn(() => Promise.resolve(mockAuth.allowed)),
}));

jest.mock('../services/ProjectAccessService', () => ({
  actorUserId: jest.fn(user => (user ? (user.userId ?? user.id ?? null) : null)),
  assertProjectMember: jest.fn(),
}));

jest.mock('../services/FlowMetricsService', () => ({
  getFlowMetrics: jest.fn(),
  FlowMetricsService: jest.fn(),
}));

const app = require('../index');
const ProjectAccessService = require('../services/ProjectAccessService');
const FlowMetricsService = require('../services/FlowMetricsService');
const { ForbiddenError, NotFoundError } = require('../errors/HttpError');

const SAMPLE = {
  generatedAt: '2026-12-30T12:00:00.000Z',
  projectId: 5,
  scope: 'project',
  window: '7d',
  truncated: false,
  sampleSize: 3,
  truncatedAt: null,
  stages: [],
};

function auth(req) {
  return req.set('Authorization', 'Bearer user-token');
}

describe('fg-46 GET /api/v1/metrics/flow', () => {
  const originalMetricsToken = process.env.METRICS_TOKEN;

  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.user = { userId: 7, id: 7, role: 'member', email: 'member@test.com' };
    mockAuth.allowed = true;
    ProjectAccessService.assertProjectMember.mockResolvedValue(undefined);
    FlowMetricsService.getFlowMetrics.mockResolvedValue(SAMPLE);
    process.env.METRICS_TOKEN = 'scrape-only-secret';
  });

  afterAll(() => {
    if (originalMetricsToken === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = originalMetricsToken;
  });

  test('FR11 rejects missing user auth (401)', async () => {
    const res = await request(app).get('/api/v1/metrics/flow?projectId=5');
    expect(res.statusCode).toBe(401);
    expect(FlowMetricsService.getFlowMetrics).not.toHaveBeenCalled();
  });

  test('FR11 never accepts METRICS_TOKEN as a user credential', async () => {
    const resWithHeader = await request(app)
      .get('/api/v1/metrics/flow?projectId=5')
      .set('X-Metrics-Token', 'scrape-only-secret');
    expect(resWithHeader.statusCode).toBe(401);
    expect(resWithHeader.body.success).toBe(false);

    const resWithBearer = await request(app)
      .get('/api/v1/metrics/flow?projectId=5')
      .set('Authorization', 'Bearer scrape-only-secret');
    expect(resWithBearer.statusCode).toBe(401);

    expect(FlowMetricsService.getFlowMetrics).not.toHaveBeenCalled();
  });

  test('FR11 requires DASHBOARD_READ permission', async () => {
    mockAuth.allowed = false;
    const res = await auth(request(app).get('/api/v1/metrics/flow?projectId=5'));
    expect(res.statusCode).toBe(403);
    expect(FlowMetricsService.getFlowMetrics).not.toHaveBeenCalled();
  });

  test('FR11 project member gets project-scoped metrics with validated query', async () => {
    mockAuth.user = { userId: 7, id: 7, role: 'project_admin' };
    const res = await auth(
      request(app).get('/api/v1/metrics/flow?projectId=5&window=30d')
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, data: SAMPLE });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(ProjectAccessService.assertProjectMember).toHaveBeenCalledWith(
      7, 5, { role: 'project_admin' }
    );
    expect(FlowMetricsService.getFlowMetrics).toHaveBeenCalledWith({
      projectId: 5,
      window: '30d',
    });
  });

  test('FR11 agent owner/owner userId uses owner identity for membership', async () => {
    mockAuth.user = { userId: '42', id: 3, role: 'member' };
    const res = await auth(request(app).get('/api/v1/metrics/flow?projectId=5'));
    expect(res.statusCode).toBe(200);
    expect(ProjectAccessService.assertProjectMember).toHaveBeenCalledWith(
      '42', 5, { role: 'member' }
    );
  });

  test('FR11 outsider gets 403 without running the query', async () => {
    ProjectAccessService.assertProjectMember.mockRejectedValueOnce(
      new ForbiddenError('Not a project member')
    );
    const res = await auth(request(app).get('/api/v1/metrics/flow?projectId=5'));
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(FlowMetricsService.getFlowMetrics).not.toHaveBeenCalled();
  });

  test('FR11 unknown project returns 404 from membership helper', async () => {
    ProjectAccessService.assertProjectMember.mockRejectedValueOnce(
      new NotFoundError('Project not found')
    );
    const res = await auth(request(app).get('/api/v1/metrics/flow?projectId=99'));
    expect(res.statusCode).toBe(404);
    expect(FlowMetricsService.getFlowMetrics).not.toHaveBeenCalled();
  });

  test('FR11 non-super_admin global view is forbidden', async () => {
    mockAuth.user = { userId: 7, id: 7, role: 'project_admin' };
    const res = await auth(request(app).get('/api/v1/metrics/flow'));
    expect(res.statusCode).toBe(403);
    expect(ProjectAccessService.assertProjectMember).not.toHaveBeenCalled();
    expect(FlowMetricsService.getFlowMetrics).not.toHaveBeenCalled();
  });

  test('FR11 super_admin global view skips membership and passes null projectId', async () => {
    mockAuth.user = { userId: 1, id: 1, role: 'super_admin' };
    FlowMetricsService.getFlowMetrics.mockResolvedValueOnce({
      ...SAMPLE, projectId: null, scope: 'global',
    });
    const res = await auth(request(app).get('/api/v1/metrics/flow?window=90d'));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.scope).toBe('global');
    expect(ProjectAccessService.assertProjectMember).not.toHaveBeenCalled();
    expect(FlowMetricsService.getFlowMetrics).toHaveBeenCalledWith({
      projectId: null,
      window: '90d',
    });
  });

  test('FR11 Joi rejects invalid projectId and window before any query', async () => {
    const invalidProject = await auth(
      request(app).get('/api/v1/metrics/flow?projectId=abc')
    );
    expect(invalidProject.statusCode).toBe(400);
    expect(invalidProject.body.error.code).toBe('VALIDATION_ERROR');

    const invalidWindow = await auth(
      request(app).get('/api/v1/metrics/flow?projectId=5&window=1y')
    );
    expect(invalidWindow.statusCode).toBe(400);
    expect(FlowMetricsService.getFlowMetrics).not.toHaveBeenCalled();
    expect(ProjectAccessService.assertProjectMember).not.toHaveBeenCalled();
  });

  test('FR11 defaults window to 7d', async () => {
    const res = await auth(request(app).get('/api/v1/metrics/flow?projectId=5'));
    expect(res.statusCode).toBe(200);
    expect(FlowMetricsService.getFlowMetrics).toHaveBeenCalledWith({
      projectId: 5,
      window: '7d',
    });
  });

  test('NFR3 route is documented in the OpenAPI spec', () => {
    const spec = require('../api/openapi-generated.json');
    expect(spec.paths['/metrics/flow']).toBeTruthy();
    expect(spec.paths['/metrics/flow'].get.responses['200']).toBeTruthy();
    expect(spec.components.schemas.FlowMetrics).toBeTruthy();
  });
});
