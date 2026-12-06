const crypto = require('crypto');

const GitProjectService = require('../../services/GitProjectService');
const GitWebhookService = require('../../services/GitWebhookService');
const { encrypt, decrypt } = require('../../utils/crypto');
const { pool } = require('../../db');

const OLD_SECRET = 'old-rotation-secret';
const created = [];

function bodyFor(number = 1) {
  return JSON.stringify({
    action: 'opened',
    number,
    pull_request: {
      number,
      html_url: `https://git.example.test/fg71/app/pulls/${number}`,
      state: 'open',
      head: { ref: 'vibecode/ticket-71', sha: 'head-sha' },
      base: { ref: 'main' },
      updated_at: '2026-12-02T12:00:00Z',
    },
    repository: { full_name: 'fg71/app', owner: { login: 'fg71' }, name: 'app' },
  });
}

function headersFor(secret, deliveryId, body) {
  return {
    'x-forgejo-event': 'pull_request',
    'x-forgejo-delivery': deliveryId,
    'x-forgejo-signature': crypto.createHmac('sha256', secret).update(body).digest('hex'),
  };
}

async function createProjectRepo() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'fg71 rotation', 'project_admin') RETURNING id`,
    [`fg71-${stamp}@example.test`]
  );
  const project = await pool.query(
    'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`fg71 ${stamp}`, user.rows[0].id]
  );
  const repo = await pool.query(
    `INSERT INTO project_repos
       (project_id, provider, repo_url, provider_base_url, auth_mode,
        webhook_secret_encrypted, is_active)
     VALUES ($1, 'forgejo', $2, 'https://git.example.test', 'pat', $3, TRUE)
     RETURNING id`,
    [
      project.rows[0].id,
      'https://git.example.test/fg71/app.git',
      encrypt(OLD_SECRET),
    ]
  );
  const ctx = {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    repoId: repo.rows[0].id,
  };
  created.push(ctx);
  return ctx;
}

async function secretRow(repoId) {
  const result = await pool.query(
    `SELECT webhook_secret_encrypted, webhook_previous_secret_encrypted,
            webhook_previous_secret_expires_at
       FROM project_repos WHERE id = $1`,
    [repoId]
  );
  return result.rows[0];
}

async function deliveryOutcome(repoId, deliveryId) {
  const result = await pool.query(
    `SELECT outcome FROM git_webhook_deliveries
      WHERE repo_id = $1 AND delivery_id = $2`,
    [repoId, deliveryId]
  );
  return result.rows[0] ? result.rows[0].outcome : null;
}

afterEach(async () => {
  delete process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;
  while (created.length) {
    const ctx = created.pop();
    await pool.query('DELETE FROM projects WHERE id = $1', [ctx.projectId]);
    await pool.query('DELETE FROM users WHERE id = $1', [ctx.userId]);
  }
});

describe('git webhook rotation grace (real DB)', () => {
  test('FR1/FR2: keeps the old secret for the grace and accepts its deliveries', async () => {
    const ctx = await createProjectRepo();

    const rotated = await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');
    const row = await secretRow(ctx.repoId);
    expect(decrypt(row.webhook_secret_encrypted)).toBe(rotated.secret);
    expect(decrypt(row.webhook_previous_secret_encrypted)).toBe(OLD_SECRET);
    expect(new Date(row.webhook_previous_secret_expires_at).getTime())
      .toBeGreaterThan(Date.now());
    expect(rotated).not.toHaveProperty('previousSecret');
    expect(new Date(rotated.previousSecretExpiresAt).getTime())
      .toBe(new Date(row.webhook_previous_secret_expires_at).getTime());
    const info = await GitProjectService.getWebhookInfo(ctx.projectId, 'forgejo');
    expect(info).not.toHaveProperty('previousSecret');
    expect(new Date(info.previousSecretExpiresAt).getTime())
      .toBe(new Date(row.webhook_previous_secret_expires_at).getTime());

    const body = bodyFor(1);
    const result = await GitWebhookService.receive(
      ctx.projectId,
      'forgejo',
      headersFor(OLD_SECRET, 'fg71-old-1', body),
      body
    );
    expect(result).toMatchObject({ outcome: 'ignored', reason: 'ticket_binding_pending' });
    expect(await deliveryOutcome(ctx.repoId, 'fg71-old-1')).toBe('ignored');
  });

  test('FR2/NFR2: rejects the old secret after the grace expires without a row', async () => {
    const ctx = await createProjectRepo();
    const rotated = await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');
    expect(decrypt((await secretRow(ctx.repoId)).webhook_secret_encrypted))
      .toBe(rotated.secret);

    await pool.query(
      `UPDATE project_repos
          SET webhook_previous_secret_expires_at = NOW() - INTERVAL '1 second'
        WHERE id = $1`,
      [ctx.repoId]
    );
    const expiredInfo = await GitProjectService.getWebhookInfo(ctx.projectId, 'forgejo');
    expect(expiredInfo.previousSecretExpiresAt).toBeNull();

    const body = bodyFor(2);
    await expect(
      GitWebhookService.receive(
        ctx.projectId,
        'forgejo',
        headersFor(OLD_SECRET, 'fg71-old-expired', body),
        body
      )
    ).rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(await deliveryOutcome(ctx.repoId, 'fg71-old-expired')).toBeNull();
  });

  test('FR2: accepts the new secret and a second rotation replaces the previous one', async () => {
    const ctx = await createProjectRepo();
    const first = await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');

    const body = bodyFor(3);
    const result = await GitWebhookService.receive(
      ctx.projectId,
      'forgejo',
      headersFor(first.secret, 'fg71-new-1', body),
      body
    );
    expect(result).toMatchObject({ outcome: 'ignored' });
    expect(await deliveryOutcome(ctx.repoId, 'fg71-new-1')).toBe('ignored');

    const second = await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');
    const row = await secretRow(ctx.repoId);
    expect(decrypt(row.webhook_secret_encrypted)).toBe(second.secret);
    expect(decrypt(row.webhook_previous_secret_encrypted)).toBe(first.secret);

    const originalBody = bodyFor(4);
    await expect(
      GitWebhookService.receive(
        ctx.projectId,
        'forgejo',
        headersFor(OLD_SECRET, 'fg71-original-after-second', originalBody),
        originalBody
      )
    ).rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(await deliveryOutcome(ctx.repoId, 'fg71-original-after-second')).toBeNull();

    const previousBody = bodyFor(5);
    const previousAccepted = await GitWebhookService.receive(
      ctx.projectId,
      'forgejo',
      headersFor(first.secret, 'fg71-previous-after-second', previousBody),
      previousBody
    );
    expect(previousAccepted).toMatchObject({ outcome: 'ignored' });
  });

  test('NFR3: grace 0 clears the previous secret and rejects the old key', async () => {
    process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS = '0';
    const ctx = await createProjectRepo();

    const rotated = await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');
    const row = await secretRow(ctx.repoId);
    expect(row.webhook_previous_secret_encrypted).toBeNull();
    expect(row.webhook_previous_secret_expires_at).toBeNull();
    expect(rotated.previousSecretExpiresAt).toBeNull();
    expect((await GitProjectService.getWebhookInfo(ctx.projectId, 'forgejo'))
      .previousSecretExpiresAt).toBeNull();

    const body = bodyFor(6);
    await expect(
      GitWebhookService.receive(
        ctx.projectId,
        'forgejo',
        headersFor(OLD_SECRET, 'fg71-zero-old', body),
        body
      )
    ).rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    expect(await deliveryOutcome(ctx.repoId, 'fg71-zero-old')).toBeNull();

    const accepted = await GitWebhookService.receive(
      ctx.projectId,
      'forgejo',
      headersFor(rotated.secret, 'fg71-zero-new', body),
      body
    );
    expect(accepted).toMatchObject({ outcome: 'ignored' });
  });

  test('FR1/NFR1: cleanup clears expired previous secrets and keeps a live grace', async () => {
    const expired = await createProjectRepo();
    const live = await createProjectRepo();

    const expiredRotated = await GitProjectService.rotateWebhookSecret(
      expired.projectId, 'forgejo');
    await GitProjectService.rotateWebhookSecret(live.projectId, 'forgejo');

    await pool.query(
      `UPDATE project_repos
          SET webhook_previous_secret_expires_at = NOW() - INTERVAL '1 minute'
        WHERE id = $1`,
      [expired.repoId]
    );
    await pool.query(
      `UPDATE project_repos
          SET webhook_previous_secret_expires_at = NOW() + INTERVAL '1 hour'
        WHERE id = $1`,
      [live.repoId]
    );

    const cleared = await GitProjectService.cleanupExpiredWebhookSecrets();
    expect(cleared).toBeGreaterThanOrEqual(1);

    const expiredRow = await secretRow(expired.repoId);
    expect(expiredRow.webhook_previous_secret_encrypted).toBeNull();
    expect(expiredRow.webhook_previous_secret_expires_at).toBeNull();
    expect(decrypt(expiredRow.webhook_secret_encrypted)).toBe(expiredRotated.secret);

    const liveRow = await secretRow(live.repoId);
    expect(decrypt(liveRow.webhook_previous_secret_encrypted)).toBe(OLD_SECRET);
    expect(liveRow.webhook_previous_secret_expires_at).not.toBeNull();

    const liveBody = bodyFor(7);
    const liveAccepted = await GitWebhookService.receive(
      live.projectId,
      'forgejo',
      headersFor(OLD_SECRET, 'fg71-cleanup-live', liveBody),
      liveBody
    );
    expect(liveAccepted).toMatchObject({ outcome: 'ignored' });

    const expiredBody = bodyFor(8);
    await expect(
      GitWebhookService.receive(
        expired.projectId,
        'forgejo',
        headersFor(OLD_SECRET, 'fg71-cleanup-expired', expiredBody),
        expiredBody
      )
    ).rejects.toMatchObject({ statusCode: 401, code: 'WEBHOOK_UNAUTHORIZED' });
  });

  test('FR1/FR2: an undecryptable previous ciphertext hides the expiry', async () => {
    const ctx = await createProjectRepo();
    await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');

    await pool.query(
      `UPDATE project_repos
          SET webhook_previous_secret_encrypted = 'not-ciphertext'
        WHERE id = $1`,
      [ctx.repoId]
    );

    const info = await GitProjectService.getWebhookInfo(ctx.projectId, 'forgejo');
    expect(info.configured).toBe(true);
    expect(info.previousSecretExpiresAt).toBeNull();
    expect(info.previousSecretUsable).toBe(false);

    await pool.query(
      `UPDATE project_repos
          SET webhook_previous_secret_encrypted = NULL,
              webhook_secret_encrypted = 'not-ciphertext'
        WHERE id = $1`,
      [ctx.repoId]
    );
    const rotated = await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');
    expect(rotated.previousSecretExpiresAt).toBeNull();
    expect(rotated.previousSecretUsable).toBeNull();
    const row = await secretRow(ctx.repoId);
    expect(row.webhook_previous_secret_encrypted).toBeNull();
    expect(row.webhook_previous_secret_expires_at).toBeNull();
    expect(decrypt(row.webhook_secret_encrypted)).toBe(rotated.secret);
  });

  test('FR1/NFR1: a corrupt or missing current ciphertext hides the expiry', async () => {
    const ctx = await createProjectRepo();
    await GitProjectService.rotateWebhookSecret(ctx.projectId, 'forgejo');

    await pool.query(
      `UPDATE project_repos SET webhook_secret_encrypted = 'not-ciphertext'
        WHERE id = $1`,
      [ctx.repoId]
    );
    const corrupt = await GitProjectService.getWebhookInfo(ctx.projectId, 'forgejo');
    expect(corrupt.configured).toBe(true);
    expect(corrupt.currentSecretUsable).toBe(false);
    expect(corrupt.previousSecretUsable).toBe(true);
    expect(corrupt.previousSecretExpiresAt).toBeNull();

    await pool.query(
      'UPDATE project_repos SET webhook_secret_encrypted = NULL WHERE id = $1',
      [ctx.repoId]
    );
    const missing = await GitProjectService.getWebhookInfo(ctx.projectId, 'forgejo');
    expect(missing.configured).toBe(false);
    expect(missing.currentSecretUsable).toBeNull();
    expect(missing.previousSecretUsable).toBe(true);
    expect(missing.previousSecretExpiresAt).toBeNull();
  });
});
