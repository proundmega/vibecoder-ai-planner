const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const FORWARD_067 = path.join(__dirname, '../../migrations/067_repo_profile_events.sql');
const FORWARD_101 = path.join(__dirname, '../../migrations/101_repo_profile_event_audit.sql');
const ROLLBACK_101 = path.join(
  __dirname,
  '../../migrations/101_repo_profile_event_audit_rollback.sql'
);
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('Migration 101 repo profile event audit (real DB, disposable schema)', () => {
  let client;
  let schema;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be set for integration tests');
    }
    client = await pool.connect();
    schema = `repo_profile_event_audit_${suffix}`;
  });

  afterAll(async () => {
    if (client) client.release();
    await pool.end();
  });

  test('FR2/NFR1/NFR2: enforces append-only, bounds rows, survives parent deletion and rolls back', async () => {
    await client.query('BEGIN');
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET LOCAL search_path TO ${schema}, public`);
      await client.query('CREATE TABLE users (id BIGSERIAL PRIMARY KEY)');
      await client.query('CREATE TABLE projects (id BIGSERIAL PRIMARY KEY)');
      await client.query(
        `CREATE TABLE repo_profiles (
           id UUID PRIMARY KEY DEFAULT gen_random_uuid()
         )`
      );
      const user = await client.query('INSERT INTO users DEFAULT VALUES RETURNING id');
      const project = await client.query('INSERT INTO projects DEFAULT VALUES RETURNING id');
      const profile = await client.query(
        'INSERT INTO repo_profiles DEFAULT VALUES RETURNING id'
      );
      const userId = user.rows[0].id;
      const projectId = project.rows[0].id;
      const profileId = profile.rows[0].id;

      await client.query(fs.readFileSync(FORWARD_067, 'utf8'));
      await client.query(fs.readFileSync(FORWARD_101, 'utf8'));

      const foreignKeys = await client.query(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'repo_profile_events'::regclass AND contype = 'f'`
      );
      expect(foreignKeys.rows).toEqual([]);

      const inserted = await client.query(
        `INSERT INTO repo_profile_events
           (project_id, profile_id, version, actor_id, action, from_status, to_status, metadata)
         VALUES ($1, $2, 3, $3, 'activated', 'draft', 'active',
                 '{"previous_active_id":null}'::jsonb)
         RETURNING id`,
        [projectId, profileId, userId]
      );
      const eventId = inserted.rows[0].id;

      await client.query('SAVEPOINT append_update');
      await expect(client.query(
        "UPDATE repo_profile_events SET action = 'retired' WHERE id = $1",
        [eventId]
      )).rejects.toThrow(/append-only/);
      await client.query('ROLLBACK TO SAVEPOINT append_update');

      await client.query('SAVEPOINT append_delete');
      await expect(client.query('DELETE FROM repo_profile_events WHERE id = $1', [eventId]))
        .rejects.toThrow(/retention/);
      await client.query('ROLLBACK TO SAVEPOINT append_delete');

      await client.query('SAVEPOINT bad_metadata');
      await expect(client.query(
        `INSERT INTO repo_profile_events (project_id, action, metadata)
         VALUES ($1, 'created', '[]'::jsonb)`,
        [projectId]
      )).rejects.toThrow(/repo_profile_events_metadata_check/);
      await client.query('ROLLBACK TO SAVEPOINT bad_metadata');

      await client.query('SAVEPOINT oversized_metadata');
      await expect(client.query(
        `INSERT INTO repo_profile_events (project_id, action, metadata)
         VALUES ($1, 'created', $2::jsonb)`,
        [projectId, JSON.stringify({ big: 'x'.repeat(17000) })]
      )).rejects.toThrow(/repo_profile_events_metadata_check/);
      await client.query('ROLLBACK TO SAVEPOINT oversized_metadata');

      const invalidRows = [
        ["INSERT INTO repo_profile_events (project_id, action) VALUES (0, 'created')", []],
        [
          "INSERT INTO repo_profile_events (project_id, action, version) VALUES ($1, 'created', 0)",
          [projectId],
        ],
        [
          "INSERT INTO repo_profile_events (project_id, action, version) VALUES ($1, 'created', 1000001)",
          [projectId],
        ],
        [
          "INSERT INTO repo_profile_events (project_id, action, from_status) VALUES ($1, 'created', 'bogus')",
          [projectId],
        ],
      ];
      for (const [sql, params] of invalidRows) {
        await client.query('SAVEPOINT bad_column');
        await expect(client.query(sql, params)).rejects.toThrow(/repo_profile_events_/);
        await client.query('ROLLBACK TO SAVEPOINT bad_column');
      }

      // Parent deletion must not rewrite or fail because of the immutable event.
      await client.query('SAVEPOINT parent_delete');
      await client.query('DELETE FROM projects WHERE id = $1', [projectId]);
      const surviving = await client.query(
        'SELECT project_id, profile_id, action FROM repo_profile_events WHERE id = $1',
        [eventId]
      );
      expect(surviving.rows[0]).toEqual({
        project_id: String(projectId),
        profile_id: profileId,
        action: 'activated',
      });
      await client.query('ROLLBACK TO SAVEPOINT parent_delete');

      // Retention opt-in GUC allows a controlled delete.
      await client.query("SET LOCAL repo_profile.allow_event_purge = 'on'");
      const purged = await client.query(
        'DELETE FROM repo_profile_events WHERE id = $1',
        [eventId]
      );
      expect(purged.rowCount).toBe(1);

      // Re-insert a valid event for the rollback FK validation path.
      await client.query(
        `INSERT INTO repo_profile_events
           (project_id, profile_id, version, actor_id, action, to_status, metadata)
         VALUES ($1, $2, 4, $3, 'created', 'draft', '{}'::jsonb)`,
        [projectId, profileId, userId]
      );

      await client.query(fs.readFileSync(ROLLBACK_101, 'utf8'));

      const trigger = await client.query(
        `SELECT tgname FROM pg_trigger
          WHERE tgname = 'trg_repo_profile_events_append_only'
            AND tgrelid = 'repo_profile_events'::regclass`
      );
      expect(trigger.rows).toHaveLength(0);
      const restoredFks = await client.query(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'repo_profile_events'::regclass AND contype = 'f'
          ORDER BY conname`
      );
      expect(restoredFks.rows.map((row) => row.conname)).toEqual([
        'repo_profile_events_actor_id_fkey',
        'repo_profile_events_profile_id_fkey',
        'repo_profile_events_project_id_fkey',
      ]);
      const index = await client.query(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = $1 AND indexname = 'idx_repo_profile_events_created_at'`,
        [schema]
      );
      expect(index.rows).toHaveLength(0);

      // The restored FK cascades on project delete again.
      await client.query('DELETE FROM projects WHERE id = $1', [projectId]);
      const remaining = await client.query('SELECT count(*)::int AS count FROM repo_profile_events');
      expect(remaining.rows[0].count).toBe(0);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
