const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const FORWARD_SQL = path.join(__dirname, '../../migrations/052_harness_budgets.sql');
const ROLLBACK_SQL = path.join(__dirname, '../../migrations/052_harness_budgets_rollback.sql');
const FREE_MODEL_SQL = path.join(__dirname, '../../migrations/089_free_model_pricing.sql');
const FREE_MODEL_ROLLBACK_SQL = path.join(
  __dirname,
  '../../migrations/089_free_model_pricing_rollback.sql'
);
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('Migration 052 harness budgets (real DB, transactional)', () => {
  let client;
  let schema;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be set for integration tests');
    }
    client = await pool.connect();
    schema = `harness_budgets_test_${suffix}`;
  });

  afterAll(async () => {
    if (client) client.release();
    await pool.end();
  });

  test('applies usage/policy/kill-switch constraints and rolls back completely', async () => {
    await client.query('BEGIN');
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET LOCAL search_path TO ${schema}, public`);
      await client.query('CREATE TABLE users (id BIGINT PRIMARY KEY)');
      await client.query('CREATE TABLE projects (id BIGINT PRIMARY KEY)');
      await client.query('CREATE TABLE tickets (id BIGINT PRIMARY KEY, project_id BIGINT)');
      await client.query('CREATE TABLE agents (id BIGINT PRIMARY KEY)');
      await client.query(
        `CREATE TABLE harness_runs (
           id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
           ticket_id BIGINT,
           started_at TIMESTAMPTZ DEFAULT NOW()
         )`
      );
      await client.query(
        `CREATE TABLE usage_logs (
           id BIGSERIAL PRIMARY KEY,
           project_id BIGINT,
           agent_id BIGINT,
           provider_type TEXT,
           model TEXT,
           tokens_in INTEGER DEFAULT 0,
           tokens_out INTEGER DEFAULT 0,
           cost_usd NUMERIC(12,6) DEFAULT 0,
           duration_ms INTEGER DEFAULT 0,
           ticket_id BIGINT,
           request_type TEXT DEFAULT 'chat',
           metadata JSONB DEFAULT '{}'
         )`
      );
      await client.query('INSERT INTO users (id) VALUES (1)');
      await client.query('INSERT INTO projects (id) VALUES (7)');
      await client.query('INSERT INTO tickets (id, project_id) VALUES (42, 7)');
      await client.query('INSERT INTO agents (id) VALUES (9)');

      await client.query(fs.readFileSync(FORWARD_SQL, 'utf8'));

      const tables = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1
           AND table_name IN ('harness_usage','model_prices',
                              'harness_budget_policies','harness_kill_switches',
                              'harness_kill_switch_audit')
         ORDER BY table_name`,
        [schema]
      );
      expect(tables.rows.map((row) => row.table_name)).toEqual([
        'harness_budget_policies',
        'harness_kill_switch_audit',
        'harness_kill_switches',
        'harness_usage',
        'model_prices',
      ]);

      const runColumns = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'harness_runs'
           AND column_name IN ('budget_reserved_usd','artifacts_finalized_at')
         ORDER BY column_name`,
        [schema]
      );
      expect(runColumns.rows.map((row) => row.column_name)).toEqual([
        'artifacts_finalized_at',
        'budget_reserved_usd',
      ]);

      await client.query(
        `INSERT INTO usage_logs
           (project_id, agent_id, provider_type, model, request_type, metadata)
         VALUES (7, 9, 'harness', 'gpt-4o', 'harness',
                 '{"run_id":"run-1"}'::jsonb)`
      );
      await client.query('SAVEPOINT duplicate_usage');
      await expect(client.query(
        `INSERT INTO usage_logs
           (project_id, agent_id, provider_type, model, request_type, metadata)
         VALUES (7, 9, 'harness', 'gpt-4o', 'harness',
                 '{"run_id":"run-1"}'::jsonb)`
      )).rejects.toThrow(/duplicate key/);
      await client.query('ROLLBACK TO SAVEPOINT duplicate_usage');

      await client.query(
        `INSERT INTO harness_budget_policies
           (project_id, scope, routing_policy, warn_ratio)
         VALUES (7, 'project', 'free_then_paid', 0.8)`
      );
      await client.query('SAVEPOINT duplicate_policy');
      await expect(client.query(
        `INSERT INTO harness_budget_policies
           (project_id, scope, routing_policy, warn_ratio)
         VALUES (7, 'project', 'free_only', 0.7)`
      )).rejects.toThrow(/duplicate key/);
      await client.query('ROLLBACK TO SAVEPOINT duplicate_policy');

      await client.query(
        `INSERT INTO harness_kill_switches (scope, project_id, enabled)
         VALUES ('project', 7, TRUE)`
      );
      await client.query('SAVEPOINT duplicate_switch');
      await expect(client.query(
        `INSERT INTO harness_kill_switches (scope, project_id, enabled)
         VALUES ('project', 7, FALSE)`
      )).rejects.toThrow(/duplicate key/);
      await client.query('ROLLBACK TO SAVEPOINT duplicate_switch');

      await client.query(
        `INSERT INTO harness_kill_switch_audit
           (scope, project_id, enabled, reason, actor_id)
         VALUES ('project', 7, TRUE, 'test', 1)`
      );
      await client.query('SAVEPOINT audit_update');
      await expect(client.query(
        "UPDATE harness_kill_switch_audit SET reason = 'tampered'"
      )).rejects.toThrow(/append-only/);
      await client.query('ROLLBACK TO SAVEPOINT audit_update');

      await client.query(fs.readFileSync(ROLLBACK_SQL, 'utf8'));

      const remaining = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1
           AND table_name IN ('harness_usage','model_prices',
                              'harness_budget_policies','harness_kill_switches',
                              'harness_kill_switch_audit')`,
        [schema]
      );
      expect(remaining.rows).toHaveLength(0);

      const index = await client.query(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = $1 AND indexname = 'idx_harness_runs_ticket_started'`,
        [schema]
      );
      expect(index.rows).toHaveLength(0);
    } finally {
      await client.query('ROLLBACK');
    }
  });

  test('migration 089 applies idempotently, preserves history and rolls back only the new row', async () => {
    const freeSchema = `free_model_prices_test_${suffix}`;
    await client.query('BEGIN');
    try {
      await client.query(`CREATE SCHEMA ${freeSchema}`);
      await client.query(`SET LOCAL search_path TO ${freeSchema}, public`);
      await client.query('CREATE TABLE users (id BIGINT PRIMARY KEY)');
      await client.query('CREATE TABLE projects (id BIGINT PRIMARY KEY)');
      await client.query('CREATE TABLE tickets (id BIGINT PRIMARY KEY, project_id BIGINT)');
      await client.query('CREATE TABLE agents (id BIGINT PRIMARY KEY)');
      await client.query(
        `CREATE TABLE harness_runs (
           id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
           ticket_id BIGINT,
           started_at TIMESTAMPTZ DEFAULT NOW()
         )`
      );
      await client.query(
        `CREATE TABLE usage_logs (
           id BIGSERIAL PRIMARY KEY,
           project_id BIGINT,
           agent_id BIGINT,
           provider_type TEXT,
           model TEXT,
           tokens_in INTEGER DEFAULT 0,
           tokens_out INTEGER DEFAULT 0,
           cost_usd NUMERIC(12,6) DEFAULT 0,
           duration_ms INTEGER DEFAULT 0,
           ticket_id BIGINT,
           request_type TEXT DEFAULT 'chat',
           metadata JSONB DEFAULT '{}'
         )`
      );
      await client.query(fs.readFileSync(FORWARD_SQL, 'utf8'));
      const before = await client.query(
        'SELECT COUNT(*)::int AS count FROM model_prices'
      );
      const beamBefore = await client.query(
        "SELECT input_per_million, output_per_million, cached_per_million FROM model_prices WHERE model = 'beam-free'"
      );
      expect(beamBefore.rows).toHaveLength(1);

      await client.query(fs.readFileSync(FREE_MODEL_SQL, 'utf8'));
      await client.query(fs.readFileSync(FREE_MODEL_SQL, 'utf8'));

      const inserted = await client.query(
        `SELECT input_per_million, output_per_million, cached_per_million, effective_from
           FROM model_prices
          WHERE model = 'subq-savant-1.4-free'`
      );
      expect(inserted.rows).toHaveLength(1);
      expect(Number(inserted.rows[0].input_per_million)).toBe(0);
      expect(Number(inserted.rows[0].output_per_million)).toBe(0);
      expect(Number(inserted.rows[0].cached_per_million)).toBe(0);
      expect(new Date(inserted.rows[0].effective_from).toISOString())
        .toBe('2026-12-17T00:00:00.000Z');
      const after = await client.query('SELECT COUNT(*)::int AS count FROM model_prices');
      expect(after.rows[0].count).toBe(before.rows[0].count + 1);
      const beamAfter = await client.query(
        "SELECT input_per_million, output_per_million, cached_per_million FROM model_prices WHERE model = 'beam-free'"
      );
      expect(beamAfter.rows).toEqual(beamBefore.rows);

      await client.query(fs.readFileSync(FREE_MODEL_ROLLBACK_SQL, 'utf8'));
      const remaining = await client.query(
        "SELECT model FROM model_prices WHERE model = 'subq-savant-1.4-free'"
      );
      expect(remaining.rows).toHaveLength(0);
      const finalCount = await client.query('SELECT COUNT(*)::int AS count FROM model_prices');
      expect(finalCount.rows[0].count).toBe(before.rows[0].count);
      const beamFinal = await client.query(
        "SELECT model FROM model_prices WHERE model = 'beam-free'"
      );
      expect(beamFinal.rows).toHaveLength(1);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
