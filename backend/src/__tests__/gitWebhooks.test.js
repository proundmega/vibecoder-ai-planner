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
jest.mock('../utils/logger', () => ({
  warn: jest.fn(), error: jest.fn(), info: jest.fn(),
}));

const GitProjectService = require('../services/GitProjectService');
const { pool } = require('../db');
const { encrypt, decrypt } = require('../utils/crypto');
const Project = require('../models/project');
const logger = require('../utils/logger');

describe('fg-63 webhook secret service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Project.findById.mockResolvedValue({ id: 1, ownerId: 'user-1' });
    encrypt.mockImplementation(value => `enc:${value}`);
    decrypt.mockImplementation(value => String(value).replace(/^enc:/, ''));
  });

  afterEach(() => {
    delete process.env.GIT_WEBHOOK_BASE_URL;
    delete process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;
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
    expect(sql).toContain('webhook_previous_secret_encrypted');
    expect(sql).toContain('webhook_previous_secret_expires_at');
    expect(sql.split('RETURNING')[1]).toContain('webhook_secret_encrypted');
    expect(params.slice(0, 4)).toEqual([1, 'forgejo', `enc:${result.secret}`, 86400]);
    expect(params[4]).toBeInstanceOf(Date);
    const expectedExpiry = Date.now() + 86400 * 1000;
    expect(params[4].getTime()).toBeGreaterThanOrEqual(expectedExpiry - 2000);
    expect(params[4].getTime()).toBeLessThanOrEqual(expectedExpiry + 2000);
    expect(result).not.toHaveProperty('previousSecret');
    expect(result.previousSecretExpiresAt).toBeNull();
  });

  it('FR1: rotation can disable the grace window with 0', async () => {
    process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '0';
    pool.query.mockResolvedValue({
      rows: [{ provider: 'forgejo', webhook_secret_created_at: new Date() }],
    });

    await GitProjectService.rotateWebhookSecret(1, 'forgejo');

    const [, params] = pool.query.mock.calls[0];
    expect(params[3]).toBe(0);
    expect(params[4]).toBeNull();
    expect((await GitProjectService.rotateWebhookSecret(1, 'forgejo'))
      .previousSecretExpiresAt).toBeNull();
    delete process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;
  });

  it('FR1: treats an empty grace env as the 86400 default', async () => {
    process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '';
    pool.query.mockResolvedValue({
      rows: [{ provider: 'forgejo', webhook_secret_created_at: new Date() }],
    });

    await GitProjectService.rotateWebhookSecret(1, 'forgejo');

    const [, params] = pool.query.mock.calls[0];
    expect(params[3]).toBe(86400);
  });

  it('FR1: clamps an oversized grace window to 30 days', async () => {
    process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '99999999999';
    pool.query.mockResolvedValue({
      rows: [{ provider: 'forgejo', webhook_secret_created_at: new Date() }],
    });

    await GitProjectService.rotateWebhookSecret(1, 'forgejo');

    const [, params] = pool.query.mock.calls[0];
    expect(params[3]).toBe(30 * 24 * 60 * 60);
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
      currentSecretUsable: true,
      previousSecretUsable: null,
      previousSecretExpiresAt: null,
    });
    expect(result).not.toHaveProperty('secret');
  });

  it('FR1: returns only an unexpired previous-secret expiry', async () => {
    const future = new Date(Date.now() + 60 * 1000);
    const posted = {
      provider: 'github',
      webhook_secret_encrypted: 'enc:ciphertext',
      webhook_secret_created_at: new Date('2026-11-29T10:00:00Z'),
      webhook_previous_secret_encrypted: 'enc:previous',
    };
    pool.query.mockResolvedValueOnce({
      rows: [{ ...posted, webhook_previous_secret_expires_at: future }],
    });

    const active = await GitProjectService.getWebhookInfo(1, 'github');
    expect(active.previousSecretExpiresAt).toEqual(future);
    expect(active.previousSecretUsable).toBe(true);

    decrypt.mockClear();
    pool.query.mockResolvedValueOnce({
      rows: [{
        ...posted,
        webhook_previous_secret_expires_at: new Date(Date.now() - 60 * 1000),
      }],
    });
    const expired = await GitProjectService.getWebhookInfo(1, 'github');
    expect(expired.previousSecretExpiresAt).toBeNull();
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(decrypt).toHaveBeenCalledWith('enc:ciphertext');
    expect(decrypt).toHaveBeenCalledWith('enc:previous');

    process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '0';
    decrypt.mockClear();
    pool.query.mockResolvedValueOnce({
      rows: [{ ...posted, webhook_previous_secret_expires_at: future }],
    });
    const killed = await GitProjectService.getWebhookInfo(1, 'github');
    expect(killed.previousSecretExpiresAt).toBeNull();
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(decrypt).toHaveBeenCalledWith('enc:ciphertext');
    expect(decrypt).toHaveBeenCalledWith('enc:previous');
    delete process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;

    pool.query.mockResolvedValueOnce({
      rows: [{
        ...posted,
        webhook_previous_secret_encrypted: null,
        webhook_previous_secret_expires_at: future,
      }],
    });
    const inconsistent = await GitProjectService.getWebhookInfo(1, 'github');
    expect(inconsistent.previousSecretExpiresAt).toBeNull();
  });

  it('FR1: hides an expiry whose previous ciphertext cannot be decrypted', async () => {
    decrypt.mockImplementation(value => {
      if (value === 'corrupt') throw new Error('bad key');
      return String(value).replace(/^enc:/, '');
    });
    pool.query.mockResolvedValueOnce({
      rows: [{
        provider: 'github',
        webhook_secret_encrypted: 'enc:ciphertext',
        webhook_secret_created_at: new Date('2026-11-29T10:00:00Z'),
        webhook_previous_secret_encrypted: 'corrupt',
        webhook_previous_secret_expires_at: new Date(Date.now() + 60 * 1000),
      }],
    });

    const result = await GitProjectService.getWebhookInfo(1, 'github');

    expect(result.previousSecretExpiresAt).toBeNull();
    expect(result.previousSecretUsable).toBe(false);
    expect(result.currentSecretUsable).toBe(true);
    expect(decrypt).toHaveBeenCalledWith('corrupt');
  });

  it('FR1: hides the expiry when the current secret is missing or corrupt', async () => {
    const row = {
      provider: 'github',
      webhook_secret_encrypted: 'enc:current',
      webhook_secret_created_at: new Date('2026-11-29T10:00:00Z'),
      webhook_previous_secret_encrypted: 'enc:previous',
      webhook_previous_secret_expires_at: new Date(Date.now() + 60 * 1000),
    };

    pool.query.mockResolvedValueOnce({
      rows: [{ ...row, webhook_secret_encrypted: null }],
    });
    const missing = await GitProjectService.getWebhookInfo(1, 'github');
    expect(missing.previousSecretExpiresAt).toBeNull();
    expect(missing.currentSecretUsable).toBeNull();

    decrypt.mockImplementation(value => {
      if (value === 'corrupt-current') throw new Error('bad key');
      return String(value).replace(/^enc:/, '');
    });
    pool.query.mockResolvedValueOnce({
      rows: [{ ...row, webhook_secret_encrypted: 'corrupt-current' }],
    });
    const corrupt = await GitProjectService.getWebhookInfo(1, 'github');
    expect(corrupt.previousSecretExpiresAt).toBeNull();
    expect(corrupt.currentSecretUsable).toBe(false);
    expect(decrypt).toHaveBeenCalledWith('corrupt-current');
  });

  it('FR2: returns the retained previous expiry after rotation', async () => {
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    pool.query.mockResolvedValueOnce({
      rows: [{
        provider: 'forgejo',
        webhook_secret_created_at: new Date(),
        webhook_secret_encrypted: 'enc:new',
        webhook_previous_secret_encrypted: 'enc:previous',
        webhook_previous_secret_expires_at: expiresAt,
      }],
    });

    const result = await GitProjectService.rotateWebhookSecret(1, 'forgejo');

    expect(result.previousSecretExpiresAt).toEqual(expiresAt);
    expect(result.currentSecretUsable).toBe(true);
    expect(result.previousSecretUsable).toBe(true);
    expect(result).not.toHaveProperty('previousSecret');
    expect(result).not.toHaveProperty('webhook_previous_secret_encrypted');
    expect(result).not.toHaveProperty('previousSecretEncrypted');

    pool.query.mockResolvedValueOnce({
      rows: [{
        provider: 'forgejo',
        webhook_secret_created_at: new Date(),
        webhook_secret_encrypted: 'enc:new',
        webhook_previous_secret_encrypted: null,
        webhook_previous_secret_expires_at: expiresAt,
      }],
    });
    const inconsistent = await GitProjectService.rotateWebhookSecret(1, 'forgejo');
    expect(inconsistent.previousSecretExpiresAt).toBeNull();

    decrypt.mockImplementation(value => {
      if (value === 'corrupt') throw new Error('bad key');
      return String(value).replace(/^enc:/, '');
    });
    pool.query.mockResolvedValueOnce({
      rows: [{
        id: 7,
        provider: 'forgejo',
        webhook_secret_created_at: new Date(),
        webhook_secret_encrypted: 'enc:new',
        webhook_previous_secret_encrypted: 'corrupt',
        webhook_previous_secret_expires_at: expiresAt,
      }],
    });
    pool.query.mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const corrupt = await GitProjectService.rotateWebhookSecret(1, 'forgejo');
    expect(corrupt.previousSecretExpiresAt).toBeNull();
    expect(corrupt.previousSecretUsable).toBeNull();
    expect(pool.query.mock.calls.at(-1)[0]).toContain('webhook_previous_secret_encrypted = NULL');
    expect(pool.query.mock.calls.at(-1)[0]).toContain('webhook_previous_secret_encrypted = $2');
    expect(pool.query.mock.calls.at(-1)[1]).toEqual([7, 'corrupt']);
    expect(decrypt).toHaveBeenCalledWith('corrupt');

    decrypt.mockImplementation(value => {
      if (value === 'corrupt-current') throw new Error('bad key');
      return String(value).replace(/^enc:/, '');
    });
    pool.query.mockResolvedValueOnce({
      rows: [{
        id: 7,
        provider: 'forgejo',
        webhook_secret_created_at: new Date(),
        webhook_secret_encrypted: 'corrupt-current',
        webhook_previous_secret_encrypted: 'corrupt-current',
        webhook_previous_secret_expires_at: expiresAt,
      }],
    });
    pool.query.mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const currentCorrupt = await GitProjectService.rotateWebhookSecret(1, 'forgejo');
    expect(currentCorrupt.previousSecretExpiresAt).toBeNull();
    expect(currentCorrupt.previousSecretUsable).toBeNull();
    expect(pool.query.mock.calls.at(-1)[0]).toContain('webhook_previous_secret_encrypted = NULL');
    expect(pool.query.mock.calls.at(-1)[0]).toContain('webhook_previous_secret_encrypted = $2');
    expect(pool.query.mock.calls.at(-1)[1]).toEqual([7, 'corrupt-current']);
    expect(decrypt).toHaveBeenCalledWith('corrupt-current');
  });

  it('FG-108 FR1: scopes the self-heal to the ciphertext it read', async () => {
    decrypt.mockImplementation(value => {
      if (value === 'corrupt') throw new Error('bad key');
      return String(value).replace(/^enc:/, '');
    });
    pool.query.mockResolvedValueOnce({
      rows: [{
        id: 7,
        provider: 'forgejo',
        webhook_secret_created_at: new Date(),
        webhook_secret_encrypted: 'enc:new',
        webhook_previous_secret_encrypted: 'corrupt',
        webhook_previous_secret_expires_at: new Date(Date.now() + 60000),
      }],
    });
    // A concurrent rotation already replaced the previous value, so the
    // conditional clear matches nothing and must not null this response.
    pool.query.mockResolvedValueOnce({ rowCount: 0, rows: [] });

    const result = await GitProjectService.rotateWebhookSecret(1, 'forgejo');

    const [sql, params] = pool.query.mock.calls.at(-1);
    expect(sql).toContain('WHERE id = $1 AND webhook_previous_secret_encrypted = $2');
    expect(params).toEqual([7, 'corrupt']);
    expect(result.previousSecretUsable).toBe(false);
    expect(result.previousSecretExpiresAt).toBeNull();
  });

  it('FG-108 FR2: still returns the rotated secret when the self-heal write fails', async () => {
    decrypt.mockImplementation(value => {
      if (value === 'corrupt') throw new Error('bad key');
      return String(value).replace(/^enc:/, '');
    });
    pool.query.mockResolvedValueOnce({
      rows: [{
        id: 7,
        provider: 'forgejo',
        webhook_secret_created_at: new Date(),
        webhook_secret_encrypted: 'enc:new',
        webhook_previous_secret_encrypted: 'corrupt',
        webhook_previous_secret_expires_at: new Date(Date.now() + 60000),
      }],
    });
    pool.query.mockRejectedValueOnce(new Error('write failed'));

    const result = await GitProjectService.rotateWebhookSecret(1, 'forgejo');

    expect(result.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(result.currentSecretUsable).toBe(true);
    expect(result.previousSecretUsable).toBe(false);
    expect(result.previousSecretExpiresAt).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not clear an undecryptable previous webhook secret')
    );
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

const crypto = require('crypto');
const GitWebhookService = require('../services/GitWebhookService');

const SECRET = 'super-secret';
const PREVIOUS_SECRET = 'previous-secret';
const sign = body => signWith(SECRET, body);
const signWith = (secret, body) => crypto.createHmac('sha256', secret).update(body).digest('hex');

function repoRow(overrides = {}) {
  return {
    id: 7,
    project_id: 1,
    provider: 'forgejo',
    repo_url: 'https://git.example.test/team/app.git',
    provider_base_url: 'https://git.example.test',
    auth_mode: 'pat',
    webhook_secret_encrypted: 'enc:super-secret',
    webhook_previous_secret_encrypted: null,
    webhook_previous_secret_expires_at: null,
    ...overrides,
  };
}

function bodyFor(overrides = {}) {
  return JSON.stringify({
    action: 'opened',
    number: 5,
    pull_request: {
      number: 5,
      html_url: 'https://git.example.test/team/app/pulls/5',
      state: 'open',
      head: { ref: 'vibecode/ticket-1', sha: 'head-sha' },
      base: { ref: 'main' },
      updated_at: '2026-12-01T12:00:00Z',
    },
    repository: { full_name: 'team/app', owner: { login: 'team' }, name: 'app' },
    ...overrides,
  });
}

function headersFor(body, event = 'pull_request') {
  return headersForSecret(SECRET, body, event, 'delivery-1');
}

function headersForSecret(secret, body, event = 'pull_request', delivery = 'delivery-1') {
  return {
    'x-forgejo-event': event,
    'x-forgejo-delivery': delivery,
    'x-forgejo-signature': signWith(secret, body),
  };
}

function storedDelivery(overrides = {}) {
  return {
    id: 100, repo_id: 7, project_id: 1, provider: 'forgejo',
    delivery_id: 'delivery-1', event: 'pull_request', action: 'opened',
    outcome: 'received', review_number: 5, event_at: null,
    payload_sha256: 'hash', received_at: new Date(),
    ...overrides,
  };
}

function mockDb({ repo = repoRow(), existing = null, failFinish = false } = {}) {
  const deliveries = new Map();
  if (existing) deliveries.set(existing.delivery_id, { ...existing });
  const calls = [];
  pool.query.mockImplementation(async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('FROM project_repos')) return { rows: repo ? [repo] : [] };
    if (sql.includes('INSERT INTO git_webhook_deliveries')) {
      if (deliveries.has(params[3])) return { rows: [] };
      const row = {
        id: 100, repo_id: params[0], project_id: params[1], provider: params[2],
        delivery_id: params[3], event: params[4], action: params[5], outcome: 'received',
        review_number: params[6], event_at: params[7], payload_sha256: params[8],
      };
      deliveries.set(params[3], row);
      return { rows: [row] };
    }
    if (sql.includes('SELECT * FROM git_webhook_deliveries')) {
      const row = deliveries.get(params[1]);
      return { rows: row ? [row] : [] };
    }
    if (sql.includes('UPDATE git_webhook_deliveries')) {
      if (failFinish) throw new Error('delivery update failed');
      const row = [...deliveries.values()].find(item => item.id === params[0]);
      if (!row) return { rows: [] };
      row.outcome = params[1];
      row.error_code = params[2];
      return { rows: [{ ...row }] };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
  return { calls, deliveries };
}

describe('fg-63 webhook receiver transport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'test';
    process.env.GIT_WEBHOOKS_ENABLED = 'true';
    decrypt.mockImplementation(value => String(value).replace(/^enc:/, ''));
  });

  afterEach(() => {
    delete process.env.GIT_WEBHOOKS_ENABLED;
    delete process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;
  });

  it('FR2/FR8: verifies and audits a normalized delivery without applying it', async () => {
    const { deliveries } = mockDb();
    const body = bodyFor();

    const result = await GitWebhookService.receive('1', 'forgejo', headersFor(body), body);

    expect(result).toMatchObject({
      provider: 'forgejo',
      event: 'pull_request',
      action: 'opened',
      outcome: 'ignored',
      reason: 'ticket_binding_pending',
      reviewNumber: 5,
    });
    expect(deliveries.size).toBe(1);
    expect(deliveries.get('delivery-1')).toMatchObject({ outcome: 'ignored', error_code: 'ticket_binding_pending' });
  });

  it('FR3: duplicates return the stored outcome; only failed rows retry', async () => {
    const body = bodyFor();
    const received = mockDb({ existing: storedDelivery({ outcome: 'received' }) });
    const first = await GitWebhookService.receive('1', 'forgejo', headersFor(body), body);
    expect(first).toMatchObject({ duplicate: true, outcome: 'received' });
    expect(received.deliveries.get('delivery-1').outcome).toBe('received');

    const failed = mockDb({ existing: storedDelivery({ outcome: 'failed', error_code: 'invalid_json' }) });
    const retried = await GitWebhookService.receive('1', 'forgejo', headersFor(body), body);
    expect(retried).toMatchObject({ duplicate: false, outcome: 'ignored' });
    expect(failed.deliveries.get('delivery-1').outcome).toBe('ignored');

    const ignored = mockDb({ existing: storedDelivery({ outcome: 'ignored' }) });
    const duplicate = await GitWebhookService.receive('1', 'forgejo', headersFor(body), body);
    expect(duplicate).toMatchObject({ duplicate: true, outcome: 'ignored' });
    expect(ignored.deliveries.size).toBe(1);
  });

  it('FR2: an in-flight received duplicate is not overwritten by invalid JSON', async () => {
    const { deliveries } = mockDb({ existing: storedDelivery({ outcome: 'received' }) });

    const result = await GitWebhookService.receive('1', 'forgejo', headersFor('{'), '{');

    expect(result).toMatchObject({ duplicate: true, outcome: 'received' });
    expect(deliveries.get('delivery-1').outcome).toBe('received');
  });

  it('FR2: records invalid JSON as failed after a valid signature', async () => {
    const { deliveries } = mockDb();

    await expect(GitWebhookService.receive('1', 'forgejo', headersFor('{'), '{'))
      .rejects.toMatchObject({ statusCode: 400, code: 'INVALID_JSON' });
    expect(deliveries.get('delivery-1')).toMatchObject({ outcome: 'failed', error_code: 'invalid_json' });
  });

  it('FR3: falls back to the body hash when the provider sends no delivery id', async () => {
    const { deliveries } = mockDb();
    const body = bodyFor();
    const headers = {
      'x-forgejo-event': 'pull_request',
      'x-forgejo-signature': sign(body),
    };
    const expected = crypto.createHash('sha256').update(body).digest('hex');

    const first = await GitWebhookService.receive('1', 'forgejo', headers, body);

    expect(first).toMatchObject({ deliveryId: expected, duplicate: false });
    expect(deliveries.has(expected)).toBe(true);

    const replay = await GitWebhookService.receive('1', 'forgejo', headers, body);
    expect(replay).toMatchObject({ deliveryId: expected, duplicate: true });
    expect(deliveries.size).toBe(1);
  });

  it('FR2/NFR3: a rejected signature writes no delivery row', async () => {
    const { calls } = mockDb();
    const body = bodyFor();
    const headers = { ...headersFor(body), 'x-forgejo-signature': 'bad-signature' };

    await expect(GitWebhookService.receive('1', 'forgejo', headers, body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(calls.some(call => call.sql.includes('INSERT INTO git_webhook_deliveries')))
      .toBe(false);
  });

  it('FR2: accepts the previous secret during the rotation grace', async () => {
    const body = bodyFor();
    const { deliveries } = mockDb({
      repo: repoRow({
        webhook_previous_secret_encrypted: `enc:${PREVIOUS_SECRET}`,
        webhook_previous_secret_expires_at: new Date(Date.now() + 60_000),
      }),
    });
    const headers = headersForSecret(PREVIOUS_SECRET, body, 'pull_request', 'delivery-old');

    const result = await GitWebhookService.receive('1', 'forgejo', headers, body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'ticket_binding_pending',
    });
    expect(deliveries.get('delivery-old')).toMatchObject({ outcome: 'ignored' });
    expect(JSON.stringify(result)).not.toContain(PREVIOUS_SECRET);
    const logged = JSON.stringify([
      logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls,
    ]);
    expect(logged).not.toContain(PREVIOUS_SECRET);
    expect(logged).not.toContain(SECRET);
  });

  it('FR2/NFR2: rejects the previous secret after the grace expires', async () => {
    const body = bodyFor();
    const { calls } = mockDb({
      repo: repoRow({
        webhook_previous_secret_encrypted: `enc:${PREVIOUS_SECRET}`,
        webhook_previous_secret_expires_at: new Date(Date.now() - 1_000),
      }),
    });
    const headers = headersForSecret(PREVIOUS_SECRET, body, 'pull_request', 'delivery-expired');

    await expect(GitWebhookService.receive('1', 'forgejo', headers, body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(calls.some(call => call.sql.includes('INSERT INTO git_webhook_deliveries')))
      .toBe(false);
  });

  it('FR1: grace 0 revokes a stored previous secret immediately', async () => {
    process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '0';
    const body = bodyFor();
    const { calls } = mockDb({
      repo: repoRow({
        webhook_previous_secret_encrypted: `enc:${PREVIOUS_SECRET}`,
        webhook_previous_secret_expires_at: new Date(Date.now() + 60_000),
      }),
    });
    const headers = headersForSecret(PREVIOUS_SECRET, body, 'pull_request', 'delivery-kill');

    await expect(GitWebhookService.receive('1', 'forgejo', headers, body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(calls.some(call => call.sql.includes('INSERT INTO git_webhook_deliveries')))
      .toBe(false);
  });

  it('FR1: grace 0 keeps the current secret authoritative', async () => {
    process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '0';
    const body = bodyFor();
    const { deliveries } = mockDb({
      repo: repoRow({
        webhook_previous_secret_encrypted: `enc:${PREVIOUS_SECRET}`,
        webhook_previous_secret_expires_at: new Date(Date.now() + 60_000),
      }),
    });

    const result = await GitWebhookService.receive('1', 'forgejo', headersFor(body), body);

    expect(result).toMatchObject({ outcome: 'ignored' });
    expect(deliveries.get('delivery-1')).toMatchObject({ outcome: 'ignored' });
  });

  it('FR2: rejects the previous secret when no grace expiry is set', async () => {
    const body = bodyFor();
    mockDb({
      repo: repoRow({
        webhook_previous_secret_encrypted: `enc:${PREVIOUS_SECRET}`,
        webhook_previous_secret_expires_at: null,
      }),
    });
    const headers = headersForSecret(PREVIOUS_SECRET, body, 'pull_request', 'delivery-no-grace');

    await expect(GitWebhookService.receive('1', 'forgejo', headers, body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
  });

  it('FR2: keeps the current secret authoritative while a previous secret is valid', async () => {
    const body = bodyFor();
    const { deliveries } = mockDb({
      repo: repoRow({
        webhook_previous_secret_encrypted: `enc:${PREVIOUS_SECRET}`,
        webhook_previous_secret_expires_at: new Date(Date.now() + 60_000),
      }),
    });

    const result = await GitWebhookService.receive('1', 'forgejo', headersFor(body), body);

    expect(result).toMatchObject({ outcome: 'ignored' });
    expect(deliveries.get('delivery-1')).toMatchObject({ outcome: 'ignored' });
  });

  it('NFR3: the B2a invalid-JSON path wraps a delivery-update failure as 500', async () => {
    mockDb({ failFinish: true });
    const body = '{';
    const headers = headersFor(body);

    await expect(GitWebhookService.receive('1', 'forgejo', headers, body))
      .rejects.toMatchObject({
        statusCode: 500,
        code: 'WEBHOOK_FAILED',
        message: 'Webhook delivery could not be updated',
      });
  });

  it('FR8: records an unsupported event as ignored', async () => {
    mockDb();
    const body = JSON.stringify({ action: 'created', issue: { number: 5 } });
    const headers = headersFor(body, 'issue_comment');
    headers['x-forgejo-event-type'] = 'pull_request_comment';

    const result = await GitWebhookService.receive('1', 'forgejo', headers, body);

    expect(result).toMatchObject({ outcome: 'ignored', reason: 'unsupported_event' });
  });

  it('FR2/NFR3: an undecryptable secret is 401 and writes no row', async () => {
    const { calls } = mockDb();
    decrypt.mockImplementationOnce(() => { throw new Error('bad key'); });
    const body = bodyFor();

    await expect(GitWebhookService.receive('1', 'forgejo', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(calls.some(call => call.sql.includes('INSERT INTO git_webhook_deliveries')))
      .toBe(false);
  });

  it('FR2/NFR3: an unknown provider id is 401 and writes no row', async () => {
    const { calls } = mockDb();
    const body = bodyFor();

    await expect(GitWebhookService.receive('1', 'not-a-provider', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNSUPPORTED' });
    expect(calls).toHaveLength(0);
  });

  it('FR2/NFR3: a missing secret, a disabled receiver and a local provider write no row', async () => {
    const body = bodyFor();

    const missing = mockDb({ repo: repoRow({ webhook_secret_encrypted: null }) });
    await expect(GitWebhookService.receive('1', 'forgejo', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(missing.calls.some(call => call.sql.includes('INSERT INTO git_webhook_deliveries')))
      .toBe(false);

    process.env.GIT_WEBHOOKS_ENABLED = 'false';
    const disabled = mockDb();
    await expect(GitWebhookService.receive('1', 'forgejo', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 404, code: 'WEBHOOKS_DISABLED' });
    expect(disabled.calls.some(call => call.sql.includes('INSERT INTO git_webhook_deliveries')))
      .toBe(false);

    process.env.GIT_WEBHOOKS_ENABLED = 'true';
    const local = mockDb();
    await expect(GitWebhookService.receive('1', 'local', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNSUPPORTED' });
    expect(local.calls.some(call => call.sql.includes('INSERT INTO git_webhook_deliveries')))
      .toBe(false);
  });

  it('parses the enabled flag: development defaults on, production must opt in', () => {
    expect(GitWebhookService.parseEnabled(undefined, 'development')).toBe(true);
    expect(GitWebhookService.parseEnabled(undefined, 'Production')).toBe(false);
    expect(GitWebhookService.parseEnabled('', 'PRODUCTION')).toBe(false);
    expect(GitWebhookService.parseEnabled('TRUE', 'production')).toBe(true);
    expect(GitWebhookService.parseEnabled('off', 'development')).toBe(false);
    expect(GitWebhookService.parseEnabled('nonsense', 'development')).toBe(false);
  });
});

describe('fg-78 expired webhook secret cleanup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
    delete process.env.GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE;
    delete process.env.GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES;
  });

  it('FR1: clears only expired previous secrets and returns the count', async () => {
    pool.query.mockResolvedValue({ rowCount: 2 });
    const now = new Date('2026-12-03T00:00:00Z');

    const cleared = await GitProjectService.cleanupExpiredWebhookSecrets({ now });

    expect(cleared).toBe(2);
    expect(pool.query).toHaveBeenCalledTimes(1);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('webhook_previous_secret_expires_at <= $1');
    expect(sql).toContain('ORDER BY webhook_previous_secret_expires_at, id');
    expect(sql).toContain('LIMIT $2');
    expect(sql).toContain('SET webhook_previous_secret_encrypted = NULL');
    expect(sql).not.toContain('SET webhook_secret_encrypted');
    expect(params).toEqual([now, 1000]);
  });

  it('FG-117 FR1: clears in bounded batches until a partial batch', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 1 });
    const now = new Date('2026-12-03T00:00:00Z');

    const cleared = await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 2,
      maxBatches: 5,
    });

    expect(cleared).toBe(3);
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(pool.query.mock.calls[0][1]).toEqual([now, 2]);
    expect(pool.query.mock.calls[1][1]).toEqual([now, 2]);
  });

  it('FG-117 FR1: stops at the max batch cap', async () => {
    pool.query.mockResolvedValue({ rowCount: 2 });
    const now = new Date('2026-12-03T00:00:00Z');

    const cleared = await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 2,
      maxBatches: 3,
    });

    expect(cleared).toBe(6);
    expect(pool.query).toHaveBeenCalledTimes(3);
  });

  it('FG-119 FR1: warns when every batch runs full and the cap is reached', async () => {
    pool.query.mockResolvedValue({ rowCount: 2 });
    const now = new Date('2026-12-03T00:00:00Z');

    const cleared = await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 2,
      maxBatches: 3,
    });

    expect(cleared).toBe(6);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('3-batch cap'),
      { cleared: 6, batchSize: 2, maxBatches: 3 }
    );
  });

  it('FG-119 FR1: stays quiet when a partial batch drains the table early', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 1 });
    const now = new Date('2026-12-03T00:00:00Z');

    await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 2,
      maxBatches: 5,
    });

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('FG-119 FR1: stays quiet when the partial batch lands on the final allowed pass', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 1 });
    const now = new Date('2026-12-03T00:00:00Z');

    const cleared = await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 2,
      maxBatches: 2,
    });

    expect(cleared).toBe(3);
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('FG-117 FR1: clamps explicit batch arguments', async () => {
    const now = new Date('2026-12-03T00:00:00Z');
    pool.query.mockResolvedValue({ rowCount: 0 });

    await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 0,
      maxBatches: 999,
    });
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][1]).toEqual([now, 1]);

    pool.query.mockReset();
    pool.query.mockResolvedValue({ rowCount: 1 });
    await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 1,
      maxBatches: 999,
    });
    expect(pool.query).toHaveBeenCalledTimes(20);

    pool.query.mockReset();
    pool.query.mockResolvedValue({ rowCount: 0 });
    await GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 9999,
      maxBatches: 0,
    });
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][1]).toEqual([now, 1000]);
  });

  it('FG-117 FR1: carries the committed count when a later batch fails', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockRejectedValueOnce(new Error('batch boom'));
    const now = new Date('2026-12-03T00:00:00Z');

    await expect(GitProjectService.cleanupExpiredWebhookSecrets({
      now,
      batchSize: 2,
      maxBatches: 5,
    })).rejects.toMatchObject({ message: 'batch boom', cleared: 2 });
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  it('FG-117 FR1: reads the env batch settings and clamps them', async () => {
    const now = new Date('2026-12-03T00:00:00Z');
    process.env.GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE = '250';
    process.env.GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES = '2';
    pool.query.mockResolvedValue({ rowCount: 250 });

    await GitProjectService.cleanupExpiredWebhookSecrets({ now });

    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(pool.query.mock.calls[0][1]).toEqual([now, 250]);

    process.env.GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE = '0';
    process.env.GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES = '999';
    pool.query.mockReset();
    pool.query.mockResolvedValue({ rowCount: 1 });

    await GitProjectService.cleanupExpiredWebhookSecrets({ now });

    expect(pool.query).toHaveBeenCalledTimes(20);
    expect(pool.query.mock.calls[0][1]).toEqual([now, 1]);
  });

  it('FR1: returns 0 when no previous secret is expired', async () => {
    pool.query.mockResolvedValue({ rowCount: 0 });

    await expect(GitProjectService.cleanupExpiredWebhookSecrets()).resolves.toBe(0);
  });

  it('FR1: rejects an invalid clock', async () => {
    await expect(
      GitProjectService.cleanupExpiredWebhookSecrets({ now: new Date('nope') })
    ).rejects.toBeInstanceOf(TypeError);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('FR2: runs at start, logs only non-zero clears, schedules and stops', async () => {
    jest.useFakeTimers();
    const cleanup = jest.fn().mockResolvedValueOnce(2).mockResolvedValue(0);
    const log = { info: jest.fn(), error: jest.fn() };

    const stop = GitProjectService.startWebhookSecretCleanup({
      intervalMs: 1000,
      service: { cleanupExpiredWebhookSecrets: cleanup },
      log,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith('Cleared 2 expired webhook previous secret(s).');

    jest.advanceTimersByTime(1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(log.info).toHaveBeenCalledTimes(1);

    stop();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(3000);
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it('FG-105 FR2/NFR1: a failed cleanup records no metric and keeps the schedule', async () => {
    jest.useFakeTimers();
    const cleanup = jest.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(0);
    const log = { info: jest.fn(), error: jest.fn() };
    const recordCleared = jest.fn();

    const stop = GitProjectService.startWebhookSecretCleanup({
      intervalMs: 1000,
      service: { cleanupExpiredWebhookSecrets: cleanup },
      log,
      metrics: { recordCleared },
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(log.error).toHaveBeenCalledWith('Webhook secret cleanup failed:', 'boom');
    expect(recordCleared).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(2);
    stop();
  });

  it('FG-117 NFR1: records the committed count when a later batch fails', async () => {
    jest.useFakeTimers();
    const failure = Object.assign(new Error('boom'), { cleared: 3 });
    const cleanup = jest.fn().mockRejectedValue(failure);
    const log = { info: jest.fn(), error: jest.fn() };
    const recordCleared = jest.fn();

    const stop = GitProjectService.startWebhookSecretCleanup({
      intervalMs: 1000,
      service: { cleanupExpiredWebhookSecrets: cleanup },
      log,
      metrics: { recordCleared },
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(recordCleared).toHaveBeenCalledWith(3);
    expect(log.error).toHaveBeenCalledWith('Webhook secret cleanup failed:', 'boom');
    stop();
  });

  // fg-105 FR1/FR2
  it('FG-105: uses the configured interval and records only cleared rows', async () => {
    jest.useFakeTimers();
    process.env.GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS = '120';
    const cleanup = jest.fn().mockResolvedValueOnce(4).mockResolvedValue(0);
    const log = { info: jest.fn(), error: jest.fn() };
    const recordCleared = jest.fn();

    const stop = GitProjectService.startWebhookSecretCleanup({
      service: { cleanupExpiredWebhookSecrets: cleanup },
      log,
      metrics: { recordCleared },
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(recordCleared).toHaveBeenCalledWith(4);

    jest.advanceTimersByTime(119000);
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(recordCleared).toHaveBeenCalledTimes(1);

    stop();
    delete process.env.GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS;
  });
});
