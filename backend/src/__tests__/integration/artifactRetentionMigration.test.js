const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { SQL_FILES } = require('../../migrations/apply');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const FORWARD_SQL = path.join(__dirname, '../../migrations/099_artifact_retention.sql');
const ROLLBACK_SQL = path.join(__dirname, '../../migrations/099_artifact_retention_rollback.sql');
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('Migration 099 artifact retention (real DB, transactional)', () => {
  let client;
  let schema;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be set for integration tests');
    }
    client = await pool.connect();
    schema = `artifact_retention_test_${suffix}`;
  });

  afterAll(async () => {
    if (client) client.release();
    await pool.end();
  });

  test('FR1/NFR4 registers 099 after 098 and adds an opt-in column with rollback', async () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names.indexOf('099_artifact_retention.sql')).toBeGreaterThan(
      names.indexOf('098_work_orchestration.sql')
    );

    await client.query('BEGIN');
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET LOCAL search_path TO ${schema}, public`);
      await client.query(`
        CREATE TABLE harness_privacy_policies (
          project_id BIGINT PRIMARY KEY,
          artifact_retention_days INTEGER NOT NULL DEFAULT 7
            CHECK (artifact_retention_days BETWEEN 1 AND 3650)
        )
      `);
      await client.query(
        'INSERT INTO harness_privacy_policies (project_id, artifact_retention_days) VALUES (7, 14)'
      );

      await client.query(fs.readFileSync(FORWARD_SQL, 'utf8'));

      const column = await client.query(
        `SELECT column_name, data_type, column_default, is_nullable
           FROM information_schema.columns
          WHERE table_schema = $1
            AND table_name = 'harness_privacy_policies'
            AND column_name = 'artifact_retention_enabled'`,
        [schema]
      );
      expect(column.rows).toHaveLength(1);
      expect(column.rows[0]).toMatchObject({
        data_type: 'boolean',
        is_nullable: 'NO',
      });

      const existing = await client.query(
        'SELECT artifact_retention_days, artifact_retention_enabled FROM harness_privacy_policies WHERE project_id = 7'
      );
      expect(existing.rows[0]).toEqual({
        artifact_retention_days: 14,
        artifact_retention_enabled: false,
      });

      const index = await client.query(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = $1
            AND indexname = 'idx_harness_privacy_policies_artifact_retention'`,
        [schema]
      );
      expect(index.rows).toHaveLength(1);

      await client.query(fs.readFileSync(ROLLBACK_SQL, 'utf8'));
      const afterRollback = await client.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = $1
            AND table_name = 'harness_privacy_policies'
            AND column_name = 'artifact_retention_enabled'`,
        [schema]
      );
      expect(afterRollback.rows).toHaveLength(0);
      const indexAfterRollback = await client.query(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = $1
            AND indexname = 'idx_harness_privacy_policies_artifact_retention'`,
        [schema]
      );
      expect(indexAfterRollback.rows).toHaveLength(0);

      // Re-applying is idempotent.
      await client.query(fs.readFileSync(FORWARD_SQL, 'utf8'));
      const reapplied = await client.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = $1
            AND table_name = 'harness_privacy_policies'
            AND column_name = 'artifact_retention_enabled'`,
        [schema]
      );
      expect(reapplied.rows).toHaveLength(1);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
