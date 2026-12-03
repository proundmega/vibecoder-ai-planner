const path = require('path');

const { SQL_FILES } = require('../../migrations/apply');
const { runMigrationFile } = require('./migrationSupport');

const MIGRATION = path.join(__dirname, '../../migrations/069_git_webhooks.sql');
const ROLLBACK = path.join(__dirname, '../../migrations/069_git_webhooks_rollback.sql');
const TICKET_LOOKUP = path.join(__dirname, '../../migrations/071_git_webhook_ticket_lookup.sql');
const TICKET_LOOKUP_ROLLBACK = path.join(
  __dirname, '../../migrations/071_git_webhook_ticket_lookup_rollback.sql'
);
const RETENTION = path.join(
  __dirname, '../../migrations/074_git_webhook_delivery_retention.sql'
);
const RETENTION_ROLLBACK = path.join(
  __dirname, '../../migrations/074_git_webhook_delivery_retention_rollback.sql'
);
const ROTATION_GRACE = path.join(
  __dirname, '../../migrations/075_git_webhook_rotation_grace.sql'
);
const ROTATION_GRACE_ROLLBACK = path.join(
  __dirname, '../../migrations/075_git_webhook_rotation_grace_rollback.sql'
);

function clientPool(client) {
  return { query: (...args) => client.query(...args) };
}

describe('Migration 069 git webhooks (real DB)', () => {
  test('registers 069 after 068, 071 after 069, 074 after 073 and 075 after 074', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names.indexOf('069_git_webhooks.sql')).toBeGreaterThan(
      names.indexOf('067_repo_profile_events.sql')
    );
    expect(names.indexOf('071_git_webhook_ticket_lookup.sql')).toBeGreaterThan(
      names.indexOf('069_git_webhooks.sql')
    );
    expect(names.indexOf('074_git_webhook_delivery_retention.sql')).toBeGreaterThan(
      names.indexOf('073_merge_revert.sql')
    );
    expect(names.indexOf('075_git_webhook_rotation_grace.sql')).toBeGreaterThan(
      names.indexOf('074_git_webhook_delivery_retention.sql')
    );
  });

  test('adds and rolls back the rotation grace columns', async () => {
    await global.withTransaction(async (client) => {
      const db = clientPool(client);
      await runMigrationFile(ROTATION_GRACE, db);

      const columns = await client.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_name = 'project_repos'
            AND column_name LIKE 'webhook_previous_secret%'
          ORDER BY column_name`
      );
      expect(columns.rows.map(row => row.column_name)).toEqual([
        'webhook_previous_secret_encrypted',
        'webhook_previous_secret_expires_at',
      ]);

      await runMigrationFile(ROTATION_GRACE_ROLLBACK, db);
      const after = await client.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_name = 'project_repos'
            AND column_name LIKE 'webhook_previous_secret%'`
      );
      expect(after.rows).toEqual([]);
    });
  });

  test('adds and rolls back the delivery retention index', async () => {
    await global.withTransaction(async (client) => {
      const db = clientPool(client);
      // 074 targets the table created by 069 (already in the chain); run 069
      // first so this test is also valid against a fresh schema.
      await runMigrationFile(MIGRATION, db);
      await runMigrationFile(RETENTION, db);

      const index = await client.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname = 'idx_git_webhook_deliveries_received_at'`
      );
      expect(index.rows).toHaveLength(1);
      expect(index.rows[0].indexdef).toContain('received_at');

      await runMigrationFile(RETENTION_ROLLBACK, db);
      const after = await client.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname = 'idx_git_webhook_deliveries_received_at'`
      );
      expect(after.rows).toEqual([]);
    });
  });

  test('adds and rolls back the indexed ticket PR lookup', async () => {
    await global.withTransaction(async (client) => {
      const db = clientPool(client);
      await runMigrationFile(TICKET_LOOKUP, db);

      const index = await client.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'idx_tickets_project_pr_url_key'`
      );
      expect(index.rows).toHaveLength(1);
      expect(index.rows[0].indexdef).toContain('pr_url');
      expect(index.rows[0].indexdef).toContain('deleted_at IS NULL');

      await runMigrationFile(TICKET_LOOKUP_ROLLBACK, db);
      const after = await client.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'idx_tickets_project_pr_url_key'`
      );
      expect(after.rows).toEqual([]);
    });
  });

  test('applies the schema, enforces delivery uniqueness and rolls back non-destructively', async () => {
    await global.withTransaction(async (client) => {
      const db = clientPool(client);
      await runMigrationFile(MIGRATION, db);

      const columns = await client.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_name = 'project_repos'
            AND column_name LIKE 'webhook_secret%'
          ORDER BY column_name`
      );
      expect(columns.rows.map(row => row.column_name)).toEqual([
        'webhook_secret_created_at',
        'webhook_secret_encrypted',
      ]);

      const table = await client.query(
        "SELECT to_regclass('public.git_webhook_deliveries') AS name"
      );
      expect(table.rows[0].name).toBe('git_webhook_deliveries');

      const unique = await client.query(
        `SELECT pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE conrelid = 'git_webhook_deliveries'::regclass
            AND contype = 'u'`
      );
      expect(unique.rows.some(row => (
        row.definition.includes('repo_id') && row.definition.includes('delivery_id')
      ))).toBe(true);

      const user = await client.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, 'hash', 'Webhook Rollback Test', 'project_admin')
         RETURNING id`,
        [`fg63-webhook-${Date.now()}@example.test`]
      );
      const userId = user.rows[0].id;
      const project = await client.query(
        'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
        [`Webhook Rollback ${Date.now()}`, userId]
      );
      const projectId = project.rows[0].id;
      const repo = await client.query(
        `INSERT INTO project_repos
           (project_id, provider, repo_url, is_active)
         VALUES ($1, 'forgejo', 'https://git.example.test/group/repo.git', TRUE)
         RETURNING id`,
        [projectId]
      );
      const repoId = repo.rows[0].id;

      const notification = await client.query(
        `INSERT INTO notifications (user_id, type, payload)
         VALUES ($1, 'git_review', '{"provider":"forgejo"}'::jsonb)
         RETURNING id`,
        [userId]
      );

      const delivery = {
        sql: `INSERT INTO git_webhook_deliveries
                (repo_id, project_id, provider, delivery_id, event, payload_sha256)
              VALUES ($1, $2, 'forgejo', 'delivery-1', 'pull_request', $3)`,
        params: [repoId, projectId, 'a'.repeat(64)],
      };
      await client.query(delivery.sql, delivery.params);

      await client.query('SAVEPOINT duplicate_delivery');
      await expect(client.query(delivery.sql, delivery.params))
        .rejects.toMatchObject({ code: '23505' });
      await client.query('ROLLBACK TO SAVEPOINT duplicate_delivery');

      await runMigrationFile(ROLLBACK, db);

      const tableAfter = await client.query(
        "SELECT to_regclass('public.git_webhook_deliveries') AS name"
      );
      expect(tableAfter.rows[0].name).toBeNull();
      const columnsAfter = await client.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_name = 'project_repos'
            AND column_name LIKE 'webhook_secret%'`
      );
      expect(columnsAfter.rows).toEqual([]);

      const surviving = await client.query(
        'SELECT type FROM notifications WHERE id = $1',
        [notification.rows[0].id]
      );
      expect(surviving.rows[0].type).toBe('git_review');

      const another = await client.query(
        `INSERT INTO notifications (user_id, type, payload)
         VALUES ($1, 'git_review', '{}'::jsonb)
         RETURNING id`,
        [userId]
      );
      expect(another.rows[0].id).toBeTruthy();

      const check = await client.query(
        `SELECT pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE conrelid = 'notifications'::regclass
            AND conname = 'notifications_type_check'`
      );
      expect(check.rows[0].definition).toContain('git_review');
    });
  });
});
