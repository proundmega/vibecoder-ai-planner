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

const crypto = require('crypto');
const GitWebhookService = require('../services/GitWebhookService');
const { decrypt } = require('../utils/crypto');

const SECRET = 'super-secret';
const sign = body => crypto.createHmac('sha256', SECRET).update(body).digest('hex');

function repoRow(overrides = {}) {
  return {
    id: 7,
    project_id: 1,
    provider: 'forgejo',
    repo_url: 'https://git.example.test/team/app.git',
    provider_base_url: 'https://git.example.test',
    auth_mode: 'pat',
    webhook_secret_encrypted: 'enc:super-secret',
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
  return {
    'x-forgejo-event': event,
    'x-forgejo-delivery': 'delivery-1',
    'x-forgejo-signature': sign(body),
  };
}

function storedDelivery(overrides = {}) {
  return {
    id: 100, repo_id: 7, project_id: 1, provider: 'forgejo',
    delivery_id: 'delivery-1', event: 'pull_request', action: 'opened',
    outcome: 'received', review_number: 5, event_at: null,
    payload_sha256: 'hash', received_at: new Date('2026-12-01T12:00:01Z'),
    ...overrides,
  };
}

function mockDb({ repo = repoRow(), allowInsert = true, existing = null, insertError = null } = {}) {
  const deliveries = new Map();
  if (existing) deliveries.set(existing.delivery_id, { ...existing });
  const calls = [];
  pool.query.mockImplementation(async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('FROM project_repos')) return { rows: repo ? [repo] : [] };
    if (sql.includes('INSERT INTO git_webhook_deliveries')) {
      if (insertError) throw insertError;
      if (!allowInsert || deliveries.has(params[3])) return { rows: [] };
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

  it('NFR2: falls back to the body hash when the delivery header is absent', async () => {
    const { deliveries } = mockDb();
    const body = bodyFor();
    const headers = headersFor(body);
    delete headers['x-forgejo-delivery'];

    await GitWebhookService.receive('1', 'forgejo', headers, body);
    const second = await GitWebhookService.receive('1', 'forgejo', headers, body);

    expect(second).toMatchObject({ duplicate: true });
    expect(deliveries.size).toBe(1);
  });

  it('NFR3: wraps a delivery write failure as 500', async () => {
    mockDb({ insertError: new Error('db down') });
    const body = bodyFor();

    await expect(GitWebhookService.receive('1', 'forgejo', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 500, code: 'WEBHOOK_FAILED' });
  });

  it('FR2/FR8: normalizes a GitLab merge request and audits unsupported actions', async () => {
    const repo = repoRow({
      provider: 'gitlab',
      repo_url: 'https://gitlab.example.test/group/app.git',
      provider_base_url: 'https://gitlab.example.test',
    });
    const { deliveries } = mockDb({ repo });
    const body = JSON.stringify({
      object_kind: 'merge_request',
      object_attributes: {
        iid: 9, action: 'open', draft: false, source_branch: 'feat/x', target_branch: 'main',
        url: 'https://gitlab.example.test/group/app/-/merge_requests/9',
        last_commit: { id: 'sha' },
      },
      project: { path_with_namespace: 'group/app' },
    });
    const headers = {
      'x-gitlab-event': 'Merge Request Hook',
      'x-gitlab-event-uuid': 'gl-1',
      'x-gitlab-token': SECRET,
    };
    const result = await GitWebhookService.receive('1', 'gitlab', headers, body);
    expect(result).toMatchObject({
      provider: 'gitlab', event: 'merge_request', action: 'open',
      reviewNumber: 9, reason: 'ticket_binding_pending',
    });
    expect(deliveries.size).toBe(1);

    const pushBody = JSON.stringify({ object_kind: 'push', object_attributes: { action: 'pushed' } });
    const pushHeaders = {
      'x-gitlab-event': 'Push Hook',
      'x-gitlab-event-uuid': 'gl-2',
      'x-gitlab-token': SECRET,
    };
    const unsupported = await GitWebhookService.receive('1', 'gitlab', pushHeaders, pushBody);
    expect(unsupported).toMatchObject({ event: 'Push Hook', action: 'pushed', reason: 'unsupported_event' });
  });

  it('FR2: records invalid JSON as failed after a valid signature', async () => {
    const { deliveries } = mockDb();

    await expect(GitWebhookService.receive('1', 'forgejo', headersFor('{'), '{'))
      .rejects.toMatchObject({ statusCode: 400, code: 'INVALID_JSON' });
    expect(deliveries.get('delivery-1')).toMatchObject({ outcome: 'failed', error_code: 'invalid_json' });
  });

  it('FR8: records an unsupported event as ignored', async () => {
    mockDb();
    const body = JSON.stringify({ action: 'created', issue: { number: 5 } });
    const headers = headersFor(body, 'issue_comment');
    headers['x-forgejo-event-type'] = 'pull_request_comment';

    const result = await GitWebhookService.receive('1', 'forgejo', headers, body);

    expect(result).toMatchObject({ outcome: 'ignored', reason: 'unsupported_event' });
  });

  it('FR2/NFR3: rejects wrong signatures, missing/undecryptable secrets, disabled receiver and unsupported providers', async () => {
    const body = bodyFor();
    mockDb();
    const wrong = headersFor(body);
    wrong['x-forgejo-signature'] = sign(`${body} `);
    await expect(GitWebhookService.receive('1', 'forgejo', wrong, body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });

    mockDb({ repo: repoRow({ webhook_secret_encrypted: null }) });
    await expect(GitWebhookService.receive('1', 'forgejo', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });

    mockDb();
    decrypt.mockImplementationOnce(() => { throw new Error('bad key'); });
    await expect(GitWebhookService.receive('1', 'forgejo', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });

    await expect(GitWebhookService.receive('1', 'unknown', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNSUPPORTED' });

    process.env.GIT_WEBHOOKS_ENABLED = 'false';
    await expect(GitWebhookService.receive('1', 'forgejo', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 404, code: 'WEBHOOKS_DISABLED' });

    process.env.GIT_WEBHOOKS_ENABLED = 'true';
    await expect(GitWebhookService.receive('1', 'local', headersFor(body), body))
      .rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNSUPPORTED' });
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
