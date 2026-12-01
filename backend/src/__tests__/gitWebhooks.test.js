jest.mock('../db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../models/project');
jest.mock('../models/ticket');
jest.mock('../models/user');
jest.mock('../services/PermissionService', () => ({ hasPermission: jest.fn() }));
jest.mock('../services/GitHubAppAuthService', () => ({
  getAuthMode: jest.fn(),
  isPatAllowed: jest.fn(),
  assertProjectEnabled: jest.fn(),
  mintToken: jest.fn(),
  clearCacheForProject: jest.fn(),
}));
jest.mock('../utils/crypto', () => ({
  encrypt: jest.fn(value => `enc:${value}`),
  decrypt: jest.fn(value => String(value).replace(/^enc:/, '')),
}));
jest.mock('../utils/logger', () => ({ warn: jest.fn(), error: jest.fn() }));

const GitProjectService = require('../services/GitProjectService');
const { pool } = require('../db');
const { encrypt } = require('../utils/crypto');
const Project = require('../models/project');

describe('fg-63 webhook secret service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Project.findById.mockResolvedValue({ id: 1, ownerId: 'user-1' });
    encrypt.mockImplementation(value => `enc:${value}`);
  });

  afterEach(() => {
    delete process.env.GIT_WEBHOOK_BASE_URL;
  });

  it('FR1: stores an encrypted 64-character secret and returns the URL once', async () => {
    pool.query.mockResolvedValue({
      rows: [{ provider: 'forgejo', webhook_secret_created_at: new Date('2026-11-29T10:00:00Z') }],
    });

    const result = await GitProjectService.rotateWebhookSecret(1, 'Forgejo', {
      baseUrl: 'https://api.example.com/',
    });

    expect(result.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(result.provider).toBe('forgejo');
    expect(result.webhookUrl)
      .toBe('https://api.example.com/api/v1/git/webhooks/1/forgejo');
    expect(encrypt).toHaveBeenCalledWith(result.secret);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('webhook_secret_encrypted');
    expect(params).toEqual([1, 'forgejo', `enc:${result.secret}`]);
  });

  it('FR1: reports configured without returning the secret', async () => {
    const createdAt = new Date('2026-11-29T10:00:00Z');
    pool.query.mockResolvedValue({
      rows: [{
        provider: 'github',
        webhook_secret_encrypted: 'enc:ciphertext',
        webhook_secret_created_at: createdAt,
      }],
    });

    const result = await GitProjectService.getWebhookInfo(1, 'github', {
      baseUrl: 'https://api.example.com',
    });

    expect(result).toEqual({
      provider: 'github',
      configured: true,
      webhookUrl: 'https://api.example.com/api/v1/git/webhooks/1/github',
      createdAt,
    });
    expect(result).not.toHaveProperty('secret');
  });

  it('FR1: keeps each provider secret in its own row', async () => {
    const stored = new Map();
    pool.query.mockImplementation(async (sql, params) => {
      if (sql.includes('UPDATE project_repos')) {
        const [, provider, encrypted] = params;
        const row = {
          provider,
          webhook_secret_encrypted: encrypted,
          webhook_secret_created_at: new Date('2026-11-29T10:00:00Z'),
        };
        stored.set(provider, row);
        return { rows: [row] };
      }
      if (sql.includes('SELECT provider, webhook_secret_encrypted')) {
        const [, provider] = params;
        return { rows: stored.has(provider) ? [stored.get(provider)] : [] };
      }
      return { rows: [] };
    });

    const forgejo = await GitProjectService.rotateWebhookSecret(1, 'forgejo', {
      baseUrl: 'https://api.example.com',
    });
    const github = await GitProjectService.rotateWebhookSecret(1, 'github', {
      baseUrl: 'https://api.example.com',
    });

    expect(forgejo.secret).not.toBe(github.secret);
    expect(stored.get('forgejo').webhook_secret_encrypted).toBe(`enc:${forgejo.secret}`);
    expect(stored.get('github').webhook_secret_encrypted).toBe(`enc:${github.secret}`);

    expect((await GitProjectService.getWebhookInfo(1, 'forgejo')).configured).toBe(true);
    expect((await GitProjectService.getWebhookInfo(1, 'github')).configured).toBe(true);
  });

  it('FR1: falls back to GIT_WEBHOOK_BASE_URL and trims trailing slashes', async () => {
    process.env.GIT_WEBHOOK_BASE_URL = 'https://hooks.example.com/';
    pool.query.mockResolvedValue({
      rows: [{ provider: 'gitlab', webhook_secret_encrypted: null }],
    });

    const result = await GitProjectService.getWebhookInfo(1, 'gitlab');

    expect(result.configured).toBe(false);
    expect(result.webhookUrl)
      .toBe('https://hooks.example.com/api/v1/git/webhooks/1/gitlab');
  });

  it('FR1: rejects a provider without webhook support before a write', async () => {
    await expect(GitProjectService.rotateWebhookSecret(1, 'local'))
      .rejects.toThrow('Webhooks are not supported for local');
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('FR1: rejects a provider with no active repository row', async () => {
    pool.query.mockResolvedValue({ rows: [] });

    await expect(GitProjectService.rotateWebhookSecret(1, 'forgejo'))
      .rejects.toThrow('No active forgejo repository connected to this project');
  });

  it('FR1: rejects a missing project', async () => {
    Project.findById.mockResolvedValue(null);

    await expect(GitProjectService.rotateWebhookSecret(1, 'github'))
      .rejects.toThrow('Project not found');
    expect(pool.query).not.toHaveBeenCalled();
  });
});
