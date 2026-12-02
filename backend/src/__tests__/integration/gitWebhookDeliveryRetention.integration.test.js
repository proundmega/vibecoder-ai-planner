const service = require('../../services/GitWebhookDeliveryRetentionService');
const { pool } = require('../../db');

const NOW = new Date('2026-12-02T12:00:00.000Z');
const OLD = new Date('2020-01-01T00:00:00.000Z');
const RECENT = new Date('2026-12-01T00:00:00.000Z');
const created = [];

async function createProjectRepo(label) {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', $2, 'project_admin') RETURNING id`,
    [`fg66-${label}-${stamp}@example.test`, `fg66 ${label}`]
  );
  const project = await pool.query(
    'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`fg66 ${label} ${stamp}`, user.rows[0].id]
  );
  const repo = await pool.query(
    `INSERT INTO project_repos
       (project_id, provider, repo_url, is_active)
     VALUES ($1, 'forgejo', $2, TRUE) RETURNING id`,
    [project.rows[0].id, `https://git.example.test/fg66/${stamp}.git`]
  );
  const ctx = {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    repoId: repo.rows[0].id,
  };
  created.push(ctx);
  return ctx;
}

async function addDelivery(ctx, deliveryId, receivedAt, {
  outcome = 'applied',
  ticketId = null,
} = {}) {
  await pool.query(
    `INSERT INTO git_webhook_deliveries
       (repo_id, project_id, provider, delivery_id, event, outcome,
        ticket_id, payload_sha256, received_at)
     VALUES ($1, $2, 'forgejo', $3, 'pull_request', $4, $5, $6, $7)`,
    [
      ctx.repoId,
      ctx.projectId,
      deliveryId,
      outcome,
      ticketId,
      'a'.repeat(64),
      receivedAt,
    ]
  );
}

async function repoDeliveryIds(repoId) {
  const result = await pool.query(
    'SELECT delivery_id FROM git_webhook_deliveries WHERE repo_id = $1 ORDER BY id',
    [repoId]
  );
  return result.rows.map((row) => row.delivery_id);
}

afterEach(async () => {
  while (created.length) {
    const ctx = created.pop();
    await pool.query('DELETE FROM projects WHERE id = $1', [ctx.projectId]);
    await pool.query('DELETE FROM users WHERE id = $1', [ctx.userId]);
  }
});

describe('git webhook delivery retention (real DB)', () => {
  test('FR1/FR2: deletes only rows older than the cutoff and is idempotent', async () => {
    const ctx = await createProjectRepo('window');
    await addDelivery(ctx, 'old-window', OLD);
    await addDelivery(ctx, 'recent-window', RECENT, { outcome: 'ignored' });

    const result = await service.purgeExpired({
      now: NOW,
      retentionDays: 30,
      batchSize: 100,
      maxBatches: 10,
    });

    expect(result.deleted).toBe(1);
    expect(await repoDeliveryIds(ctx.repoId)).toEqual(['recent-window']);

    const second = await service.purgeExpired({
      now: NOW,
      retentionDays: 30,
      batchSize: 100,
      maxBatches: 10,
    });
    expect(second.deleted).toBe(0);
    expect(await repoDeliveryIds(ctx.repoId)).toEqual(['recent-window']);
  });

  test('FR2/NFR3: a capped run leaves the remainder for the next run', async () => {
    const ctx = await createProjectRepo('cap');
    for (let day = 1; day <= 3; day += 1) {
      await addDelivery(ctx, `old-cap-${day}`, new Date(`2020-01-0${day}T00:00:00.000Z`));
    }

    const first = await service.purgeExpired({
      now: NOW,
      retentionDays: 30,
      batchSize: 1,
      maxBatches: 2,
    });
    expect(first).toMatchObject({ deleted: 2, batches: 2, capped: true });
    expect(await repoDeliveryIds(ctx.repoId)).toHaveLength(1);

    const second = await service.purgeExpired({
      now: NOW,
      retentionDays: 30,
      batchSize: 1,
      maxBatches: 2,
    });
    expect(second).toMatchObject({ deleted: 1, capped: false });
    expect(await repoDeliveryIds(ctx.repoId)).toEqual([]);
  });

  test('FR1/NFR4: 0 disables deletion but keeps the row', async () => {
    const ctx = await createProjectRepo('disabled');
    await addDelivery(ctx, 'old-disabled', OLD);

    const result = await service.purgeExpired({ now: NOW, retentionDays: 0 });

    expect(result).toMatchObject({ disabled: true, deleted: 0, batches: 0 });
    expect(await repoDeliveryIds(ctx.repoId)).toEqual(['old-disabled']);
  });

  test('FR5: prunes across projects and leaves tickets/notifications intact', async () => {
    const first = await createProjectRepo('global-a');
    const second = await createProjectRepo('global-b');
    const ticket = await pool.query(
      `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
       VALUES ($1, 'fg66 retention ticket', 'test', 'review', 'review', $2)
       RETURNING id`,
      [first.projectId, first.userId]
    );
    const ticketId = ticket.rows[0].id;
    const notification = await pool.query(
      `INSERT INTO notifications (user_id, project_id, ticket_id, type, payload)
       VALUES ($1, $2, $3, 'git_review', '{}'::jsonb) RETURNING id`,
      [first.userId, first.projectId, ticketId]
    );
    await addDelivery(first, 'old-global-a', OLD, { ticketId });
    await addDelivery(second, 'old-global-b', OLD);

    const result = await service.purgeExpired({
      now: NOW,
      retentionDays: 30,
      batchSize: 100,
      maxBatches: 10,
    });

    expect(result.deleted).toBe(2);
    expect(await repoDeliveryIds(first.repoId)).toEqual([]);
    expect(await repoDeliveryIds(second.repoId)).toEqual([]);

    const ticketAfter = await pool.query('SELECT id FROM tickets WHERE id = $1', [ticketId]);
    expect(ticketAfter.rows).toHaveLength(1);
    const notificationAfter = await pool.query(
      'SELECT id FROM notifications WHERE id = $1',
      [notification.rows[0].id]
    );
    expect(notificationAfter.rows).toHaveLength(1);
  });
});
