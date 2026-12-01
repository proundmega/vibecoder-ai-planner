jest.mock('../db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../utils/crypto', () => ({
  decrypt: jest.fn(value => String(value).replace(/^enc:/, '')),
  encrypt: jest.fn(value => `enc:${value}`),
}));
jest.mock('../utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }));

const { GitWebhookDeliveryService } = require('../services/GitWebhookDeliveryService');

const HEAD = 'a'.repeat(40);
const REPO = {
  id: 1,
  project_id: 1,
  provider: 'github',
  repo_url: 'https://github.com/acme/widgets',
  webhook_secret_encrypted: 'enc:secret',
};
const TICKET = {
  id: 42,
  project_id: 1,
  pr_url: 'https://github.com/acme/widgets/pull/42',
  branch_name: 'feat/login',
  status: 'review',
  phase: 'review',
  pr_state: 'open',
};

function event(overrides = {}) {
  return {
    deliveryId: 'delivery-1',
    event: 'pull_request',
    action: 'opened',
    eventAt: '2026-12-01T10:00:00Z',
    repository: 'acme/widgets',
    number: 42,
    url: 'https://github.com/acme/widgets/pull/42',
    headBranch: 'feat/login',
    headSha: HEAD,
    baseBranch: 'main',
    reviewedSha: HEAD,
    state: 'open',
    reviewDecision: null,
    ...overrides,
  };
}

function setup({
  repo = REPO,
  ticket = TICKET,
  normalized = event(),
  verify = true,
  supports = true,
  insert = true,
  existing = null,
  last = null,
  caps = { supportsWebhooks: true },
  config = { GIT_WEBHOOKS_ENABLED: 'true' },
} = {}) {
  const pool = {
    query: jest.fn(async (sql, params) => {
      if (/INSERT INTO git_webhook_deliveries/.test(sql)) {
        return { rows: insert ? [{ id: 7 }] : [] };
      }
      if (/FROM project_repos/.test(sql)) return { rows: repo ? [repo] : [] };
      if (/SELECT \* FROM git_webhook_deliveries/.test(sql)) {
        return { rows: existing ? [existing] : [] };
      }
      if (/FROM tickets/.test(sql)) return { rows: ticket ? [ticket] : [] };
      if (/FROM git_webhook_deliveries/.test(sql) && /event_at/.test(sql)) {
        return { rows: last ? [last] : [] };
      }
      return { rows: [] };
    }),
  };
  const provider = {
    verifyWebhook: jest.fn().mockReturnValue(verify),
    normalizeWebhookEvent: jest.fn().mockReturnValue(normalized),
  };
  const providers = {
    normalizeProviderId: jest.fn(id => String(id).toLowerCase()),
    getCapabilities: jest.fn().mockReturnValue(caps),
    registry: { get: jest.fn().mockReturnValue(provider) },
    supportsWebhookIngestion: jest.fn().mockReturnValue(supports),
  };
  const service = new GitWebhookDeliveryService({
    pool,
    providers,
    config,
    log: { warn: jest.fn() },
  });
  return { service, pool, provider, providers };
}

function headers(overrides = {}) {
  return {
    'x-github-event': 'pull_request',
    'x-github-delivery': 'delivery-1',
    ...overrides,
  };
}

function body(payload = { action: 'opened' }) {
  return Buffer.from(JSON.stringify(payload));
}

describe('GitWebhookDeliveryService (fg-63 B2)', () => {
  it('applies pr_state for a bound open event', async () => {
    const { service, pool } = setup();

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    });

    expect(result).toMatchObject({
      httpStatus: 200,
      outcome: 'applied',
      ticketId: 42,
      state: 'open',
    });
    const update = pool.query.mock.calls.find(([sql]) => /UPDATE tickets/.test(sql));
    expect(update[1]).toEqual(['open', 42, 1]);
    const finish = pool.query.mock.calls.find(([sql]) => /UPDATE git_webhook_deliveries/.test(sql));
    expect(finish[1][1]).toBe('applied');
  });

  it('returns duplicate without a second write', async () => {
    const { service, pool } = setup({
      insert: false,
      existing: { id: 7, outcome: 'applied' },
    });

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    });

    expect(result).toMatchObject({ outcome: 'duplicate' });
    expect(pool.query.mock.calls.some(([sql]) => /FROM tickets/.test(sql))).toBe(false);
  });

  it('ignores a delivery for another repository', async () => {
    const { service, pool } = setup({
      normalized: event({ repository: 'other/repo' }),
    });

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    });

    expect(result).toMatchObject({
      outcome: 'ignored',
      errorCode: 'repository_mismatch',
    });
    expect(pool.query.mock.calls.some(([sql]) => /UPDATE tickets/.test(sql))).toBe(false);
  });

  it('records invalid JSON as a failed delivery', async () => {
    const { service, pool } = setup();

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: Buffer.from('{not-json'),
    });

    expect(result).toMatchObject({ httpStatus: 400, outcome: 'failed', errorCode: 'invalid_json' });
    const insert = pool.query.mock.calls.find(([sql]) => /INSERT INTO git_webhook_deliveries/.test(sql));
    expect(insert[1][6]).toBe('failed');
    expect(insert[1][11]).toBe('invalid_json');
  });

  it('rejects a bad signature without writing', async () => {
    const { service, pool } = setup({ verify: false });

    await expect(service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    })).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_SIGNATURE' });
    expect(pool.query.mock.calls.some(([sql]) => /INSERT INTO git_webhook_deliveries/.test(sql))).toBe(false);
  });

  it('rejects a provider without webhook ingestion support', async () => {
    const { service } = setup({ supports: false });

    await expect(service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    })).rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNSUPPORTED' });
  });

  it('rejects an unknown provider as unsupported', async () => {
    const { service, providers } = setup();
    providers.normalizeProviderId.mockImplementation(() => {
      throw new Error('unsupported');
    });

    await expect(service.receive({
      projectId: 1,
      provider: 'unknown',
      headers: headers(),
      rawBody: body(),
    })).rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNSUPPORTED' });
  });

  it('returns 404 when webhooks are disabled', async () => {
    const { service } = setup({
      config: { GIT_WEBHOOKS_ENABLED: 'false' },
    });

    await expect(service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('rejects a repository without a secret', async () => {
    const { service } = setup({
      repo: { ...REPO, webhook_secret_encrypted: null },
    });

    await expect(service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    })).rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_SECRET_MISSING' });
  });

  it('ignores a stale non-terminal event', async () => {
    const { service, pool } = setup({
      last: { event_at: '2026-12-01T11:00:00Z', received_at: '2026-12-01T11:00:00Z' },
    });

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    });

    expect(result).toMatchObject({ outcome: 'ignored', errorCode: 'stale_event' });
    expect(pool.query.mock.calls.some(([sql]) => /UPDATE tickets/.test(sql))).toBe(false);
  });

  it('records a changes-requested review as pending handoff', async () => {
    const { service, pool } = setup({
      normalized: event({ state: 'review', reviewDecision: 'changes_requested' }),
    });

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    });

    expect(result).toMatchObject({
      outcome: 'ignored',
      errorCode: 'fix_handoff_pending',
      ticketId: 42,
    });
    expect(pool.query.mock.calls.some(([sql]) => /UPDATE tickets/.test(sql))).toBe(false);
  });

  it('records an unsupported event as ignored', async () => {
    const { service } = setup({ normalized: null });

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    });

    expect(result).toMatchObject({
      outcome: 'ignored',
      errorCode: 'unsupported_event',
    });
  });

  it('matches a ticket by branch when the payload has no URL', async () => {
    const { service } = setup({
      normalized: event({ url: null, repository: 'acme/widgets' }),
    });

    const result = await service.receive({
      projectId: 1,
      provider: 'github',
      headers: headers(),
      rawBody: body(),
    });

    expect(result).toMatchObject({ outcome: 'applied', ticketId: 42 });
  });
});
