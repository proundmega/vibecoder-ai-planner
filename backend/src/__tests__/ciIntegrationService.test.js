const crypto = require('crypto');

jest.mock('../utils/crypto', () => ({
  encrypt: jest.fn((value) => `enc:${Buffer.from(String(value)).toString('base64')}`),
  decrypt: jest.fn((value) => Buffer.from(String(value || '').replace(/^enc:/, ''), 'base64').toString('utf8')),
  maskToken: jest.fn(() => '****'),
}));

const { encrypt } = require('../utils/crypto');
const { CiIntegrationService } = require('../services/CiIntegrationService');

const PROJECT_ID = 7;
const TICKET_ID = 42;
const SHA = 'a'.repeat(40);
const SECRET = 'jenkins-webhook-secret';

function configRow(overrides = {}) {
  return {
    project_id: PROJECT_ID,
    provider: 'jenkins',
    base_url: 'https://jenkins.example',
    username: 'ci-user',
    api_token_encrypted: encrypt('jenkins-api-token'),
    webhook_secret_encrypted: encrypt(SECRET),
    webhook_secret_created_at: new Date('2026-12-17T00:00:00Z'),
    allowed_jobs: ['build', 'folder/test'],
    default_job: 'build',
    check_name: 'jenkins',
    required_check: true,
    enabled: true,
    ...overrides,
  };
}

function ticketRow(overrides = {}) {
  return {
    id: TICKET_ID,
    project_id: PROJECT_ID,
    status: 'review',
    phase: 'review',
    pr_url: 'https://github.com/acme/gtd/pull/1',
    reviewed_sha: SHA,
    branch_name: 'vibecode/ticket-1',
    assigned_runtime_id: 12,
    base_branch: 'main',
    merge_checks_required: [],
    repo_default_branch: 'main',
    ...overrides,
  };
}

function buildRow(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    project_id: PROJECT_ID,
    ticket_id: TICKET_ID,
    provider: 'jenkins',
    job_path: 'build',
    check_name: 'jenkins',
    head_sha: SHA,
    ref_name: 'vibecode/ticket-1',
    idempotency_key: `manual:build:${SHA}:key`,
    queue_id: 88,
    build_number: 5,
    build_url: 'https://jenkins.example/job/build/5/',
    status: 'queued',
    error_code: null,
    error_message: null,
    created_at: new Date(),
    updated_at: new Date(),
    started_at: null,
    finished_at: null,
    last_polled_at: null,
    ...overrides,
  };
}

function makeDb({ config = configRow(), ticket = ticketRow(), runSha = SHA, builds = [], custom } = {}) {
  const queries = [];
  const db = {
    query: jest.fn(async (sql, params = []) => {
      queries.push({ sql, params });
      if (custom) {
        const result = await custom(sql, params, { config, ticket, runSha, builds });
        if (result !== undefined) return result;
      }
      if (sql.includes('SELECT * FROM project_ci_configs')) {
        return { rows: config ? [{ ...config }] : [] };
      }
      if (sql.includes('SELECT id, owner_id, name, base_branch')) {
        return { rows: [{ id: PROJECT_ID, owner_id: 1, name: 'P', base_branch: 'main', merge_checks_required: '[]' }] };
      }
      if (sql.includes('FROM project_memberships')) {
        return { rows: [{ 1: 1 }] };
      }
      if (sql.includes('INSERT INTO project_ci_configs')) {
        return {
          rows: [{
            ...config,
            base_url: params[1],
            username: params[2],
            api_token_encrypted: params[3],
            allowed_jobs: params[4],
            default_job: params[5],
            check_name: params[6],
            required_check: params[7],
            enabled: params[8],
          }],
        };
      }
      if (sql.includes('FROM tickets t')) {
        return { rows: ticket ? [ticket] : [] };
      }
      if (sql.includes('SELECT head_sha FROM harness_runs')) {
        return { rows: runSha ? [{ head_sha: runSha }] : [] };
      }
      if (sql.includes('SELECT * FROM ci_builds WHERE project_id = $1 AND idempotency_key')) {
        return { rows: [] };
      }
      if (sql.includes("SELECT * FROM ci_builds") && sql.includes('status IN')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO ci_builds')) {
        return {
          rows: [buildRow({
            project_id: params[0],
            ticket_id: params[1],
            job_path: params[2],
            check_name: params[3],
            head_sha: params[4],
            ref_name: params[5],
            idempotency_key: params[6],
            queue_id: null,
            build_number: null,
            build_url: null,
            status: 'queued',
          })],
        };
      }
      if (sql.includes('UPDATE ci_builds') && sql.includes('SET queue_id')) {
        return { rows: [buildRow({ queue_id: params[1], build_url: params[2] })] };
      }
      if (sql.includes('INSERT INTO ci_audit_events')) return { rows: [] };
      if (sql.includes('FROM ci_builds')) {
        return { rows: builds };
      }
      if (sql.includes('SELECT merge_checks_required FROM projects')) {
        return { rows: [{ merge_checks_required: '[]' }] };
      }
      if (sql.includes('SELECT * FROM ci_webhook_deliveries')) return { rows: [] };
      if (sql.includes('INSERT INTO ci_webhook_deliveries')) {
        return { rows: [{ id: 1, outcome: 'received' }] };
      }
      if (sql.includes('DELETE FROM project_ci_configs')) return { rows: [] };
      if (sql.includes('UPDATE project_ci_configs')) {
        return { rows: [{ ...config, webhook_secret_encrypted: params[1] }] };
      }
      return { rows: [] };
    }),
  };
  return { db, queries };
}

describe('CiIntegrationService (fg-140)', () => {
  const savedFlag = process.env.CI_INTEGRATION_ENABLED;

  beforeEach(() => {
    process.env.CI_INTEGRATION_ENABLED = 'true';
  });

  afterAll(() => {
    if (savedFlag === undefined) delete process.env.CI_INTEGRATION_ENABLED;
    else process.env.CI_INTEGRATION_ENABLED = savedFlag;
  });

  test('FR1/NFR1 masks token and webhook secret and preserves token on update', async () => {
    const { db, queries } = makeDb();
    const client = { validateBaseUrl: jest.fn(async v => v.replace(/\/+$/, '')) };
    const service = new CiIntegrationService({ db, client });

    const created = await service.upsertConfig(
      { userId: 1, role: 'project_admin' },
      PROJECT_ID,
      {
        baseUrl: 'https://jenkins.example/',
        username: 'ci-user',
        apiToken: 'super-secret-token',
        allowedJobs: ['build'],
        defaultJob: 'build',
        checkName: 'jenkins/ci',
        requiredCheck: true,
        enabled: true,
      }
    );

    expect(created).toMatchObject({
      configured: true,
      baseUrl: 'https://jenkins.example',
      tokenConfigured: true,
      webhookConfigured: true,
      requiredCheck: true,
    });
    expect(JSON.stringify(created)).not.toContain('super-secret-token');
    expect(JSON.stringify(created)).not.toContain('jenkins-api-token');
    expect(queries.some(q => q.params.includes('ci.config_updated'))).toBe(true);

    const updated = await service.upsertConfig(
      { userId: 1, role: 'project_admin' },
      PROJECT_ID,
      { allowedJobs: ['build', 'folder/test'], defaultJob: 'build' }
    );
    expect(updated.configured).toBe(true);
    const insert = queries.filter(q => q.sql.includes('INSERT INTO project_ci_configs')).pop();
    expect(insert.params[3]).toBe(configRow().api_token_encrypted);
  });

  test('FR1 webhook secret generate/rotate reveals once and clear disables it', async () => {
    const dbState = { secret: null };
    const { db } = makeDb({
      custom: (sql, params) => {
        if (sql.includes('UPDATE project_ci_configs') && sql.includes('webhook_secret_encrypted = $2')) {
          dbState.secret = params[1];
          return { rows: [{ ...configRow(), webhook_secret_encrypted: dbState.secret, webhook_secret_created_at: new Date() }] };
        }
        if (sql.includes('UPDATE project_ci_configs') && sql.includes('webhook_secret_encrypted = NULL')) {
          dbState.secret = null;
          return { rows: [] };
        }
        return undefined;
      },
    });
    const service = new CiIntegrationService({ db });
    const generated = await service.generateWebhookSecret({ userId: 1, role: 'project_admin' }, PROJECT_ID);
    expect(generated.webhookConfigured).toBe(true);
    expect(generated.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(dbState.secret).not.toContain(generated.secret);
    const cleared = await service.clearWebhookSecret({ userId: 1, role: 'project_admin' }, PROJECT_ID);
    expect(cleared.webhookConfigured).toBe(false);
    expect(dbState.secret).toBeNull();
  });

  test('FR3 auto trigger runs once, uses fixed parameters and worker retry returns active build', async () => {
    const state = { autoDone: false, activeDone: false };
    const { db, queries } = makeDb({
      custom: (sql) => {
        if (sql.includes('idempotency_key') && state.autoDone) {
          return { rows: [buildRow({ queue_id: 77 })] };
        }
        if (sql.includes('status IN') && state.activeDone) {
          return { rows: [buildRow({ queue_id: 77 })] };
        }
        return undefined;
      },
    });
    const client = {
      validateBaseUrl: jest.fn(async v => v),
      triggerBuild: jest.fn().mockResolvedValue({ queueId: 77, queueUrl: 'https://jenkins.example/queue/item/77/' }),
    };
    const service = new CiIntegrationService({ db, client });

    const result = await service.triggerBuildFromPublish({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      headSha: SHA,
      runtimeId: 12,
    });
    expect(result).toMatchObject({ queueId: 77, status: 'queued', jobPath: 'build', headSha: SHA });
    expect(client.triggerBuild).toHaveBeenCalledWith(
      { baseUrl: 'https://jenkins.example', username: 'ci-user', apiToken: 'jenkins-api-token' },
      'build',
      expect.objectContaining({
        TICKET_ID: String(TICKET_ID),
        GIT_SHA: SHA,
        GIT_REF: 'vibecode/ticket-1',
        BASE_BRANCH: 'main',
        PR_URL: 'https://github.com/acme/gtd/pull/1',
      })
    );
    expect(queries.some(q => q.params.includes('ci.build_triggered'))).toBe(true);

    client.triggerBuild.mockClear();
    state.autoDone = true;
    const repeatedAuto = await service.triggerBuildFromPublish({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      headSha: SHA,
      runtimeId: 12,
    });
    expect(repeatedAuto.id).toBe(buildRow().id);
    expect(client.triggerBuild).not.toHaveBeenCalled();

    state.activeDone = true;
    const existing = await service.triggerBuild({
      ticketId: TICKET_ID,
      requestedSha: SHA,
      actorType: 'agent',
      actorId: 12,
      runtimeId: 12,
    });
    expect(existing.id).toBe(buildRow().id);
    expect(client.triggerBuild).not.toHaveBeenCalled();
  });

  test('FR3 auto-trigger uses the published PR URL passed by the finish hook', async () => {
    const { db } = makeDb();
    const client = {
      validateBaseUrl: jest.fn(async v => v),
      triggerBuild: jest.fn().mockResolvedValue({
        queueId: 78,
        queueUrl: 'https://jenkins.example/queue/item/78/',
      }),
    };
    const service = new CiIntegrationService({ db, client });
    const prUrl = 'https://github.com/acme/gtd/pull/99';
    await service.triggerBuildFromPublish({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      headSha: SHA,
      prUrl,
      runtimeId: 12,
    });
    expect(client.triggerBuild).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://jenkins.example' }),
      'build',
      expect.objectContaining({ PR_URL: prUrl, GIT_SHA: SHA })
    );
  });

  test('FR3 rejects non-allowlisted job and mismatched SHA', async () => {
    const { db } = makeDb();
    const client = { validateBaseUrl: jest.fn(async v => v), triggerBuild: jest.fn() };
    const service = new CiIntegrationService({ db, client });

    await expect(service.triggerBuild({
      ticketId: TICKET_ID,
      requestedSha: SHA,
      job: 'other/job',
    })).rejects.toMatchObject({ code: 'CI_JOB_NOT_ALLOWED' });
    await expect(service.triggerBuild({
      ticketId: TICKET_ID,
      requestedSha: 'b'.repeat(40),
    })).rejects.toMatchObject({ code: 'CI_SHA_MISMATCH' });
    expect(client.triggerBuild).not.toHaveBeenCalled();
  });

  test('FR6 check evidence requires exact SHA and honors requiredCheck', async () => {
    const builds = [buildRow({ status: 'success', head_sha: SHA })];
    const { db } = makeDb({ builds, config: configRow({ required_check: true }) });
    const service = new CiIntegrationService({ db });
    const evidence = await service.getCheckEvidence(PROJECT_ID, TICKET_ID, { headSha: SHA });
    expect(evidence.required).toBe(true);
    expect(evidence.check).toMatchObject({ name: 'jenkins', state: 'success' });

    const oldDb = makeDb({
      config: configRow({ required_check: true }),
      custom: (sql, params) => {
        if (sql.includes('FROM ci_builds')) {
          return { rows: params[3] === SHA ? builds : [] };
        }
        return undefined;
      },
    });
    const old = await new CiIntegrationService({ db: oldDb.db }).getCheckEvidence(
      PROJECT_ID, TICKET_ID, {
        headSha: 'b'.repeat(40),
        requiredChecks: [],
      }
    );
    expect(old.required).toBe(true);
    expect(old.check).toMatchObject({ state: 'failure', missing: true });

    const optionalDb = makeDb({ builds: [], config: configRow({ required_check: false }) });
    const optional = new CiIntegrationService({ db: optionalDb.db });
    const opt = await optional.getCheckEvidence(PROJECT_ID, TICKET_ID, {
      headSha: SHA,
      requiredChecks: [],
    });
    expect(opt.required).toBe(false);
  });

  test('FR5 logs are chunked and redacted on demand without raw persistence', async () => {
    const build = buildRow({ status: 'success', build_number: 5 });
    const { db, queries } = makeDb({
      builds: [build],
      custom: (sql) => {
        if (sql.includes('SELECT * FROM ci_builds WHERE id = $1 AND ticket_id = $2')) {
          return { rows: [build] };
        }
        return undefined;
      },
    });
    const client = {
      getConsoleText: jest.fn().mockResolvedValue(
        `log-start jenkins-api-token and ${SECRET} log-end`
      ),
    };
    const service = new CiIntegrationService({ db, client });
    const result = await service.getLogs(
      { __runtimeActor: 12 }, TICKET_ID, build.id, { offset: 0, limit: 10 }
    );
    expect(result.text).toBe('log-start ');
    expect(result.nextOffset).toBe(10);
    expect(result.truncated).toBe(true);
    expect(result.text).not.toContain('jenkins-api-token');
    const audit = queries.find(q => q.params.includes('ci.log_read'));
    expect(audit).toBeDefined();
    expect(JSON.stringify(audit.params)).not.toContain('jenkins-api-token');

    const full = await service.getLogs(
      { __runtimeActor: 12 }, TICKET_ID, build.id, { offset: 0, limit: 1000 }
    );
    expect(full.text).toContain('[REDACTED]');
    expect(full.text).not.toContain('jenkins-api-token');
    expect(full.text).not.toContain(SECRET);
  });

  test('NFR4 reconciliation maps stuck queue/running outage to terminal error', async () => {
    const oldQueue = buildRow({
      status: 'queued',
      queue_id: 88,
      created_at: new Date(Date.now() - 10 * 60 * 1000),
      updated_at: new Date(Date.now() - 10 * 60 * 1000),
    });
    const queuedDb = makeDb({
      custom: (sql) => {
        if (sql.includes('SELECT * FROM ci_builds WHERE id = $1')) return { rows: [oldQueue] };
        if (sql.includes('UPDATE ci_builds') && sql.includes("SET status = 'error'")) {
          return { rows: [{ ...oldQueue, status: 'error', error_code: 'CI_QUEUE_TIMEOUT' }] };
        }
        return undefined;
      },
    });
    const unavailable = {
      getQueueItem: jest.fn().mockRejectedValue(Object.assign(new Error('offline'), {
        code: 'CI_UNAVAILABLE',
      })),
      getBuild: jest.fn(),
    };
    const queuedResult = await new CiIntegrationService({
      db: queuedDb.db,
      client: unavailable,
    }).reconcileBuild(oldQueue.id);
    expect(queuedResult).toMatchObject({ status: 'error', errorCode: 'CI_QUEUE_TIMEOUT' });

    const oldRunning = buildRow({
      status: 'running',
      build_number: 5,
      created_at: new Date(Date.now() - 3 * 60 * 60 * 1000),
      started_at: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    const runningDb = makeDb({
      custom: (sql) => {
        if (sql.includes('SELECT * FROM ci_builds WHERE id = $1')) return { rows: [oldRunning] };
        if (sql.includes('UPDATE ci_builds') && sql.includes("SET status = 'error'")) {
          return { rows: [{ ...oldRunning, status: 'error', error_code: 'CI_BUILD_TIMEOUT' }] };
        }
        return undefined;
      },
    });
    const runningResult = await new CiIntegrationService({
      db: runningDb.db,
      client: {
        getQueueItem: jest.fn(),
        getBuild: jest.fn().mockRejectedValue(Object.assign(new Error('down'), {
          code: 'CI_TIMEOUT',
        })),
      },
    }).reconcileBuild(oldRunning.id);
    expect(runningResult).toMatchObject({ status: 'error', errorCode: 'CI_BUILD_TIMEOUT' });
  });

  test('FR4/NFR3 webhook signature, replay uniqueness and unmatched audit', async () => {
    const secret = SECRET;
    const body = Buffer.from(JSON.stringify({ jobPath: 'build', buildNumber: 5, result: 'SUCCESS' }));
    const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;

    const invalidDb = makeDb();
    const invalid = new CiIntegrationService({ db: invalidDb.db });
    await expect(invalid.receiveWebhook(
      PROJECT_ID,
      { 'x-vibecode-signature': 'sha256=' + '0'.repeat(64), 'x-vibecode-delivery': 'd1' },
      body
    )).rejects.toMatchObject({ statusCode: 401 });
    expect(invalidDb.queries.some(q => q.sql.includes('INSERT INTO ci_webhook_deliveries'))).toBe(false);

    const duplicate = makeDb({
      custom: (sql) => {
        if (sql.includes('INSERT INTO ci_webhook_deliveries')) {
          const error = new Error('duplicate');
          error.code = '23505';
          throw error;
        }
        if (sql.includes('SELECT * FROM ci_webhook_deliveries')) {
          return { rows: [{ outcome: 'applied' }] };
        }
        return undefined;
      },
    });
    const dupService = new CiIntegrationService({ db: duplicate.db });
    expect(await dupService.receiveWebhook(
      PROJECT_ID,
      { 'x-vibecode-signature': signature, 'x-vibecode-delivery': 'd1' },
      body
    )).toEqual({ accepted: true, duplicate: true, outcome: 'applied' });

    const unmatchedDb = makeDb();
    const unmatched = new CiIntegrationService({ db: unmatchedDb.db });
    expect(await unmatched.receiveWebhook(
      PROJECT_ID,
      { 'x-vibecode-signature': signature, 'x-vibecode-delivery': 'd2' },
      body
    )).toEqual({ accepted: true, outcome: 'unmatched' });
    expect(unmatchedDb.queries.some(q => q.params.includes('ci.webhook_unmatched'))).toBe(true);

    const build = buildRow({ status: 'queued', build_number: 5 });
    const appliedDb = makeDb({
      builds: [build],
      custom: (sql) => {
        if (sql.includes('SELECT * FROM ci_builds WHERE project_id = $1 AND job_path')) {
          return { rows: [build] };
        }
        if (sql.includes('UPDATE ci_builds') && sql.includes('SET status = $2')) {
          return { rows: [{ ...build, status: 'success' }] };
        }
        return undefined;
      },
    });
    const applied = new CiIntegrationService({ db: appliedDb.db });
    expect(await applied.receiveWebhook(
      PROJECT_ID,
      { 'x-vibecode-signature': signature, 'x-vibecode-delivery': 'd3' },
      body
    )).toEqual({ accepted: true, outcome: 'applied' });
  });

  test('FR4/NFR3 rejects signed webhook payloads with malformed fields or missing state', async () => {
    const { db, queries } = makeDb();
    const service = new CiIntegrationService({ db });
    const invalidPayloads = [
      {},
      { jobPath: 'build', buildNumber: 5 },
      { jobPath: '../bad', buildNumber: 5, result: 'SUCCESS' },
      { jobPath: 'build', buildNumber: 5, result: 'SUCCESS', status: 'bogus' },
      { queueId: 5, status: 'success', unexpected: 'field' },
    ];
    let index = 0;
    for (const payload of invalidPayloads) {
      const body = Buffer.from(JSON.stringify(payload));
      const signature = `sha256=${crypto.createHmac('sha256', SECRET).update(body).digest('hex')}`;
      await expect(service.receiveWebhook(
        PROJECT_ID,
        {
          'x-vibecode-signature': signature,
          'x-vibecode-delivery': `invalid-${index}`,
        },
        body
      )).rejects.toMatchObject({ statusCode: 400 });
      index += 1;
    }
    expect(queries.some(q => q.sql.includes('INSERT INTO ci_webhook_deliveries'))).toBe(false);
  });

  test('NFR4 reconcile transitions queue to running then build to success', async () => {
    const build = buildRow({ status: 'queued', queue_id: 88, build_number: null });
    const { db, queries } = makeDb({
      builds: [build],
      custom: (sql, params) => {
        if (sql.includes('SELECT * FROM ci_builds WHERE id = $1')) return { rows: [build] };
        if (sql.includes('UPDATE ci_builds') && sql.includes("status = 'running'")) {
          return { rows: [{ ...build, status: 'running', build_number: 5, build_url: 'https://jenkins.example/job/build/5/' }] };
        }
        return undefined;
      },
    });
    const client = {
      getQueueItem: jest.fn().mockResolvedValue({ status: 'running', buildNumber: 5, buildUrl: 'https://jenkins.example/job/build/5/' }),
      getBuild: jest.fn().mockResolvedValue({ status: 'success', buildNumber: 5, buildUrl: 'https://jenkins.example/job/build/5/' }),
    };
    const service = new CiIntegrationService({ db, client });
    const started = await service.reconcileBuild(build.id);
    expect(started.status).toBe('running');
    expect(started.buildNumber).toBe(5);

    build.status = 'running';
    build.build_number = 5;
    db.query.mockImplementation(async (sql, params = []) => {
      queries.push({ sql, params });
      if (sql.includes('SELECT * FROM ci_builds WHERE id = $1')) return { rows: [build] };
      if (sql.includes('SELECT * FROM project_ci_configs')) return { rows: [{ ...configRow() }] };
      if (sql.includes('UPDATE ci_builds') && sql.includes('SET status = $2')) {
        return { rows: [{ ...build, status: 'success' }] };
      }
      return { rows: [] };
    });
    const done = await service.reconcileBuild(build.id);
    expect(done.status).toBe('success');
    expect(client.getBuild).toHaveBeenCalled();
  });
});
