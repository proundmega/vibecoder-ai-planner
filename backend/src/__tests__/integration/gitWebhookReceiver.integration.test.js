const { GitWebhookDeliveryService } = require('../../services/GitWebhookDeliveryService');
const { encrypt } = require('../../utils/crypto');
const { pool: storePool } = require('../../db');

const HEAD = 'a'.repeat(40);
const REPO_URL = 'https://github.com/acme/widgets';
const PR_URL = 'https://github.com/acme/widgets/pull/42';

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Webhook Test', 'project_admin') RETURNING id`,
    [`webhook-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Webhook ${stamp}`, user.rows[0].id]
  );
  const repo = await global.db.query(
    `INSERT INTO project_repos
       (project_id, provider, repo_url, webhook_secret_encrypted)
     VALUES ($1, 'github', $2, $3) RETURNING id`,
    [project.rows[0].id, REPO_URL, encrypt('secret')]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, branch_name, pr_url,
        pr_state, reviewed_sha, owner_id)
     VALUES ($1, 'Webhook ticket', 'test', 'review', 'review', $2, $3,
             'open', $4, $5)
     RETURNING id`,
    [project.rows[0].id, 'feat/login', PR_URL, HEAD, user.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    repoId: repo.rows[0].id,
    ticketId: ticket.rows[0].id,
  };
}

async function cleanup(fixture) {
  await global.db.query('DELETE FROM git_webhook_deliveries WHERE project_id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM project_repos WHERE id = $1', [fixture.repoId]);
  await global.db.query('DELETE FROM tickets WHERE id = $1', [fixture.ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
}

function event(overrides = {}) {
  return {
    deliveryId: `delivery-${Date.now()}-${Math.random()}`,
    event: 'pull_request',
    action: 'opened',
    eventAt: '2026-12-01T10:00:00Z',
    repository: 'acme/widgets',
    number: 42,
    url: PR_URL,
    headBranch: 'feat/login',
    headSha: HEAD,
    baseBranch: 'main',
    reviewedSha: HEAD,
    state: 'open',
    reviewDecision: null,
    ...overrides,
  };
}

function serviceFor(normalized) {
  const provider = {
    verifyWebhook: jest.fn().mockReturnValue(true),
    normalizeWebhookEvent: jest.fn().mockReturnValue(normalized),
  };
  const providers = {
    normalizeProviderId: id => id,
    getCapabilities: () => ({ supportsWebhooks: true }),
    registry: { get: () => provider },
    supportsWebhookIngestion: () => true,
  };
  return new GitWebhookDeliveryService({
    pool: global.db,
    providers,
    config: { GIT_WEBHOOKS_ENABLED: 'true' },
    log: { warn: jest.fn() },
  });
}

function body(payload = { action: 'opened' }) {
  return Buffer.from(JSON.stringify(payload));
}

function headers(deliveryId) {
  return {
    'x-github-event': 'pull_request',
    'x-github-delivery': deliveryId,
  };
}

describe('fg-63 B2 webhook receiver (real DB)', () => {
  let fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  });

  afterEach(async () => {
    await cleanup(fixture);
  });

  afterAll(async () => {
    await storePool.end();
  });

  test('applies pr_state, is idempotent and ignores an older event', async () => {
    const first = event({ state: 'draft' });
    const service = serviceFor(first);

    const applied = await service.receive({
      projectId: fixture.projectId,
      provider: 'github',
      headers: headers(first.deliveryId),
      rawBody: body(),
    });
    expect(applied).toMatchObject({ outcome: 'applied', ticketId: String(fixture.ticketId) });
    let row = await global.db.query('SELECT pr_state FROM tickets WHERE id = $1', [fixture.ticketId]);
    expect(row.rows[0].pr_state).toBe('draft');

    const duplicate = await service.receive({
      projectId: fixture.projectId,
      provider: 'github',
      headers: headers(first.deliveryId),
      rawBody: body(),
    });
    expect(duplicate.outcome).toBe('duplicate');
    const count = await global.db.query(
      'SELECT COUNT(*)::int AS n FROM git_webhook_deliveries WHERE repo_id = $1',
      [fixture.repoId]
    );
    expect(count.rows[0].n).toBe(1);

    const newer = event({ state: 'merged', eventAt: '2026-12-01T11:00:00Z' });
    const newerService = serviceFor(newer);
    const merged = await newerService.receive({
      projectId: fixture.projectId,
      provider: 'github',
      headers: headers(newer.deliveryId),
      rawBody: body(),
    });
    expect(merged.outcome).toBe('applied');
    row = await global.db.query('SELECT pr_state FROM tickets WHERE id = $1', [fixture.ticketId]);
    expect(row.rows[0].pr_state).toBe('merged');

    const older = event({ state: 'open', eventAt: '2026-12-01T09:00:00Z' });
    const olderService = serviceFor(older);
    const stale = await olderService.receive({
      projectId: fixture.projectId,
      provider: 'github',
      headers: headers(older.deliveryId),
      rawBody: body(),
    });
    expect(stale).toMatchObject({ outcome: 'ignored', errorCode: 'stale_event' });
  });

  test('ignores a delivery for another repository', async () => {
    const wrong = event({ repository: 'other/repo' });
    const service = serviceFor(wrong);

    const result = await service.receive({
      projectId: fixture.projectId,
      provider: 'github',
      headers: headers(wrong.deliveryId),
      rawBody: body(),
    });

    expect(result).toMatchObject({ outcome: 'ignored', errorCode: 'repository_mismatch' });
    const row = await global.db.query('SELECT pr_state FROM tickets WHERE id = $1', [fixture.ticketId]);
    expect(row.rows[0].pr_state).toBe('open');
  });

  test('records invalid JSON as a failed delivery without touching the ticket', async () => {
    const service = serviceFor(event());

    const result = await service.receive({
      projectId: fixture.projectId,
      provider: 'github',
      headers: headers('invalid-json'),
      rawBody: Buffer.from('{not-json'),
    });

    expect(result).toMatchObject({ httpStatus: 400, outcome: 'failed', errorCode: 'invalid_json' });
    const delivery = await global.db.query(
      'SELECT outcome, error_code FROM git_webhook_deliveries WHERE repo_id = $1 AND delivery_id = $2',
      [fixture.repoId, 'invalid-json']
    );
    expect(delivery.rows[0]).toMatchObject({ outcome: 'failed', error_code: 'invalid_json' });
    const ticket = await global.db.query('SELECT pr_state FROM tickets WHERE id = $1', [fixture.ticketId]);
    expect(ticket.rows[0].pr_state).toBe('open');
  });
});
