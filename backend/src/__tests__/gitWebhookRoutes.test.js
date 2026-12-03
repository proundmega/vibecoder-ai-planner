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
const Project = require('../models/project');
const { NotFoundError, ValidationError } = require('../errors/HttpError');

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
  it('FR1: the owner lists the newest deliveries for one provider', async () => {
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries')
      .mockResolvedValue({
        provider: 'forgejo',
        deliveries: [{ id: '12', outcome: 'applied' }],
        hasMore: true,
      });

    const res = await auth(request(app)
      .get('/api/v1/git/1/repo/forgejo/webhook/deliveries?limit=5&before=12'));

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ provider: 'forgejo', hasMore: true });
    expect(res.body.data.deliveries).toHaveLength(1);
    expect(spy).toHaveBeenCalledWith('1', 'forgejo', {
      limit: 5, before: '12', outcome: null, event: null, ticketId: null,
    });
  });

  it('FR1: defaults the page to 20 without a cursor', async () => {
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries')
      .mockResolvedValue({ provider: 'github', deliveries: [], hasMore: false });

    const res = await auth(request(app)
      .get('/api/v1/git/1/repo/github/webhook/deliveries'));

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ provider: 'github', deliveries: [], hasMore: false });
    expect(spy).toHaveBeenCalledWith('1', 'github', {
      limit: 20, before: null, outcome: null, event: null, ticketId: null,
    });
  });

  it('FR2: rejects an invalid limit or cursor before the handler', async () => {
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries');

    for (const query of [
      'limit=0', 'limit=101', 'limit=abc',
      'before=abc', 'before=0',
      'before=9223372036854775808', 'before=9999999999999999999',
    ]) {
      const res = await auth(request(app)
        .get(`/api/v1/git/1/repo/forgejo/webhook/deliveries?${query}`));
      expect(res.statusCode).toBe(400);
    }
    expect(spy).not.toHaveBeenCalled();
  });


  it('FR1: forwards the outcome, event and ticket filters', async () => {
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries')
      .mockResolvedValue({ provider: 'forgejo', deliveries: [], hasMore: false });

    const res = await auth(request(app).get(
      '/api/v1/git/1/repo/forgejo/webhook/deliveries'
      + '?outcome=ignored&event=pull_request_review&ticketId=42&limit=10'
    ));

    expect(res.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledWith('1', 'forgejo', {
      limit: 10,
      before: null,
      outcome: 'ignored',
      event: 'pull_request_review',
      ticketId: '42',
    });
  });

  it('FR2: rejects an unknown outcome or a malformed ticket filter', async () => {
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries');

    for (const query of [
      'outcome=done',
      'ticketId=abc',
      'ticketId=0',
      'ticketId=9223372036854775808',
      `event=${'x'.repeat(129)}`,
    ]) {
      const res = await auth(request(app)
        .get(`/api/v1/git/1/repo/forgejo/webhook/deliveries?${query}`));
      expect(res.statusCode).toBe(400);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('FR3: a non-owner member or project admin cannot read deliveries', async () => {
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries');

    for (const role of ['member', 'project_admin']) {
      asUser('user-2', role);
      const res = await auth(request(app)
        .get('/api/v1/git/1/repo/forgejo/webhook/deliveries'));
      expect(res.statusCode).toBe(403);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('FR2: accepts the maximum bigint cursor and rejects the next value', async () => {
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries')
      .mockResolvedValue({ provider: 'forgejo', deliveries: [], hasMore: false });

    const ok = await auth(request(app)
      .get('/api/v1/git/1/repo/forgejo/webhook/deliveries?before=9223372036854775807'));
    expect(ok.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledWith(
      '1', 'forgejo', expect.objectContaining({ before: '9223372036854775807' })
    );

    spy.mockClear();
    const tooBig = await auth(request(app)
      .get('/api/v1/git/1/repo/forgejo/webhook/deliveries?before=9223372036854775808'));
    expect(tooBig.statusCode).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('FR3: a non-owner super admin reads deliveries', async () => {
    asUser('user-2', 'super_admin');
    const spy = jest.spyOn(GitWebhookService, 'listDeliveries')
      .mockResolvedValue({ provider: 'forgejo', deliveries: [], hasMore: false });

    const res = await auth(request(app)
      .get('/api/v1/git/1/repo/forgejo/webhook/deliveries'));

    expect(res.statusCode).toBe(200);
    expect(spy).toHaveBeenCalled();
  });

  it('FR3: maps a missing repository and an unsupported provider to 404/400', async () => {
    jest.spyOn(GitWebhookService, 'listDeliveries')
      .mockRejectedValueOnce(new NotFoundError('No active forgejo repository connected to this project'))
      .mockRejectedValueOnce(new ValidationError('Webhooks are not supported for local'));

    const missing = await auth(request(app)
      .get('/api/v1/git/1/repo/forgejo/webhook/deliveries'));
    const unsupported = await auth(request(app)
      .get('/api/v1/git/1/repo/local/webhook/deliveries'));

    expect(missing.statusCode).toBe(404);
    expect(unsupported.statusCode).toBe(400);
  });
});
