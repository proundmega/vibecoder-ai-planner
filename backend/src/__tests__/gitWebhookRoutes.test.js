const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));
jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
}));
jest.mock('../services/GitHubAppAuthService', () => ({
  getAuthMode: jest.fn().mockReturnValue('pat'),
  mintToken: jest.fn(),
  isPatAllowed: jest.fn().mockReturnValue(true),
}));
jest.mock('../services/AgentNodeService', () => ({
  authenticateAccessToken: jest.fn(),
  getRuntimeForNode: jest.fn(),
}));
jest.mock('jsonwebtoken', () => ({
  verify: jest.fn().mockReturnValue({ userId: 'user-1', role: 'project_admin' }),
  sign: jest.fn().mockReturnValue('mock-token'),
}));
jest.mock('../models/project');
jest.mock('../models/ticket');
jest.mock('../models/user');
jest.mock('../utils/crypto', () => ({
  encrypt: jest.fn(value => `enc:${value}`),
  decrypt: jest.fn(value => String(value).replace(/^enc:/, '')),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const app = require('../index');
const { pool } = require('../db');
const GitProjectService = require('../services/GitProjectService');
const GitWebhookService = require('../services/GitWebhookService');
const { AppError } = require('../errors/HttpError');
const Project = require('../models/project');

const originalBaseUrl = process.env.GIT_WEBHOOK_BASE_URL;

function asUser(userId = 'user-1', role = 'project_admin') {
  jwt.verify.mockReturnValue({ userId, role });
}

function auth(req) {
  return req.set('Authorization', 'Bearer mock-token');
}

function webhookInfo(overrides = {}) {
  return {
    provider: 'forgejo',
    configured: true,
    webhookUrl: 'https://api.example.com/api/v1/git/webhooks/1/forgejo',
    createdAt: new Date('2026-11-29T10:00:00Z'),
    ...overrides,
  };
}

describe('fg-63 webhook secret routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.GIT_WEBHOOK_BASE_URL;
    asUser();
    Project.findById.mockResolvedValue({ id: 1, ownerId: 'user-1' });
    pool.query.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    if (originalBaseUrl === undefined) delete process.env.GIT_WEBHOOK_BASE_URL;
    else process.env.GIT_WEBHOOK_BASE_URL = originalBaseUrl;
  });

  it('FR1: the owner rotates one provider secret and receives it once', async () => {
    const spy = jest.spyOn(GitProjectService, 'rotateWebhookSecret')
      .mockResolvedValue({
        provider: 'forgejo',
        secret: 'a'.repeat(64),
        webhookUrl: 'https://api.example.com/api/v1/git/webhooks/1/forgejo',
        createdAt: new Date('2026-11-29T10:00:00Z'),
      });

    const res = await auth(request(app)
      .post('/api/v1/git/1/repo/forgejo/webhook/secret'));

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      provider: 'forgejo',
      secret: 'a'.repeat(64),
    });
    expect(spy).toHaveBeenCalledWith(
      '1',
      'forgejo',
      expect.objectContaining({ baseUrl: expect.stringMatching(/^http:\/\//) })
    );
  });

  it('FR1: derives the receiver URL from GIT_WEBHOOK_BASE_URL when configured', async () => {
    process.env.GIT_WEBHOOK_BASE_URL = 'https://hooks.example.com';
    const spy = jest.spyOn(GitProjectService, 'rotateWebhookSecret')
      .mockResolvedValue({ provider: 'forgejo', secret: 'a'.repeat(64) });

    const res = await auth(request(app)
      .post('/api/v1/git/1/repo/forgejo/webhook/secret'));

    expect(res.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledWith('1', 'forgejo', { baseUrl: 'https://hooks.example.com' });
  });

  it('FR1: the owner reads metadata without the secret', async () => {
    jest.spyOn(GitProjectService, 'getWebhookInfo')
      .mockResolvedValue(webhookInfo());

    const res = await auth(request(app)
      .get('/api/v1/git/1/repo/forgejo/webhook'));

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      provider: 'forgejo',
      configured: true,
    });
    expect(res.body.data).not.toHaveProperty('secret');
  });

  it('FR1: a non-owner member or project admin cannot rotate or read a secret', async () => {
    Project.findById.mockResolvedValue({ id: 1, ownerId: 'user-1' });
    const rotate = jest.spyOn(GitProjectService, 'rotateWebhookSecret');
    const read = jest.spyOn(GitProjectService, 'getWebhookInfo');

    for (const role of ['member', 'project_admin']) {
      asUser('user-2', role);
      const rotateRes = await auth(request(app)
        .post('/api/v1/git/1/repo/forgejo/webhook/secret'));
      const readRes = await auth(request(app)
        .get('/api/v1/git/1/repo/forgejo/webhook'));

      expect(rotateRes.statusCode).toBe(403);
      expect(readRes.statusCode).toBe(403);
    }
    expect(rotate).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('FR1: a non-owner super admin can rotate and read', async () => {
    asUser('user-2', 'super_admin');
    Project.findById.mockResolvedValue({ id: 1, ownerId: 'user-1' });
    const rotate = jest.spyOn(GitProjectService, 'rotateWebhookSecret')
      .mockResolvedValue({
        provider: 'github', secret: 'b'.repeat(64), webhookUrl: 'https://x/1/github',
      });
    const read = jest.spyOn(GitProjectService, 'getWebhookInfo')
      .mockResolvedValue(webhookInfo({ provider: 'github' }));

    const rotateRes = await auth(request(app)
      .post('/api/v1/git/1/repo/github/webhook/secret'));
    const readRes = await auth(request(app)
      .get('/api/v1/git/1/repo/github/webhook'));

    expect(rotateRes.statusCode).toBe(200);
    expect(readRes.statusCode).toBe(200);
    expect(rotate).toHaveBeenCalledWith('1', 'github', expect.any(Object));
    expect(read).toHaveBeenCalledWith('1', 'github', expect.any(Object));
  });

  it('FR1: rejects an unknown provider path', async () => {
    const res = await auth(request(app)
      .get('/api/v1/git/1/repo/unknown/webhook'));

    expect(res.statusCode).toBe(400);
  });

  it('FR1: routes each connected provider separately', async () => {
    const spy = jest.spyOn(GitProjectService, 'rotateWebhookSecret')
      .mockImplementation(async (_projectId, provider) => ({
        provider,
        secret: (provider === 'forgejo' ? 'c' : 'd').repeat(64),
        webhookUrl: `https://api.example.com/api/v1/git/webhooks/1/${provider}`,
      }));

    await auth(request(app).post('/api/v1/git/1/repo/forgejo/webhook/secret'));
    await auth(request(app).post('/api/v1/git/1/repo/github/webhook/secret'));

    expect(spy.mock.calls.map(call => call[1])).toEqual(['forgejo', 'github']);
  });
});

describe('fg-63 webhook receiver route', () => {
  afterEach(() => jest.restoreAllMocks());

  it('FR2: captures the raw body and accepts an unauthenticated delivery', async () => {
    const receive = jest.spyOn(GitWebhookService, 'receive').mockResolvedValue({
      provider: 'forgejo', event: 'pull_request', action: 'opened', outcome: 'applied',
    });
    const raw = JSON.stringify({ action: 'opened', repository: { full_name: 'team/app' } });

    const res = await request(app)
      .post('/api/v1/git/webhooks/1/forgejo')
      .set('Content-Type', 'application/json')
      .send(raw);

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ outcome: 'applied' });
    const [projectId, provider, headers, body] = receive.mock.calls[0];
    expect(projectId).toBe('1');
    expect(provider).toBe('forgejo');
    expect(headers['content-type']).toMatch(/application\/json/);
    expect(Buffer.isBuffer(body)).toBe(true);
    expect(body.toString('utf8')).toBe(raw);
  });

  it('FR2: rejects a body over the 1 MiB cap before the service', async () => {
    const receive = jest.spyOn(GitWebhookService, 'receive');
    const res = await request(app)
      .post('/api/v1/git/webhooks/1/forgejo')
      .set('Content-Type', 'application/json')
      .send('x'.repeat(1024 * 1024 + 1));

    expect(res.statusCode).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(receive).not.toHaveBeenCalled();
  });

  it('FR2: propagates a verification failure', async () => {
    jest.spyOn(GitWebhookService, 'receive')
      .mockRejectedValue(new AppError('Webhook is not configured', 401, 'WEBHOOK_UNAUTHORIZED'));
    const res = await request(app)
      .post('/api/v1/git/webhooks/1/forgejo')
      .set('Content-Type', 'application/json')
      .send('{}');

    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('WEBHOOK_UNAUTHORIZED');
  });
});
