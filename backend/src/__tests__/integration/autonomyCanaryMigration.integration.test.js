const fs = require('fs');
const path = require('path');

const MIGRATION = path.join(__dirname, '../../migrations/085_autonomy_canary.sql');
const ROLLBACK = path.join(__dirname, '../../migrations/085_autonomy_canary_rollback.sql');

const ROLE_CHECKS = [
  'agent_node_grants_role_check',
  'agent_runtimes_role_check',
  'provider_models_roles_check',
];

async function roleCheckDefs(client) {
  const { rows } = await client.query(
    `SELECT conname, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
      WHERE conname = ANY($1::text[])
      ORDER BY conname`,
    [ROLE_CHECKS]
  );
  return Object.fromEntries(rows.map((row) => [row.conname, row.definition]));
}

describe('fg-139 migration 085 on real PostgreSQL', () => {
  test('applies, rolls back and re-applies inside a transaction', async () => {
    const migration = fs.readFileSync(MIGRATION, 'utf8');
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      // The integration bootstrap has already applied 085; start from its
      // rollback and restore it at the end via the outer ROLLBACK.
      await client.query(rollback);
      await client.query(migration);

      const tables = await client.query(
        `SELECT table_name
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])
          ORDER BY table_name`,
        [['autonomy_canary_evidence', 'autonomy_canary_projects']]
      );
      expect(tables.rows.map((row) => row.table_name)).toEqual([
        'autonomy_canary_evidence', 'autonomy_canary_projects',
      ]);

      const columns = await client.query(
        `SELECT table_name, column_name, data_type
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND (table_name, column_name) IN (
              ('autonomy_global_control', 'rollout_stage'),
              ('autonomy_decisions', 'merge_queue_id'),
              ('autonomy_decisions', 'merge_commit_sha'),
              ('autonomy_decisions', 'revert_incident_id')
            )
          ORDER BY table_name, column_name`
      );
      expect(columns.rows).toEqual([
        { table_name: 'autonomy_decisions', column_name: 'merge_commit_sha', data_type: 'text' },
        { table_name: 'autonomy_decisions', column_name: 'merge_queue_id', data_type: 'uuid' },
        { table_name: 'autonomy_decisions', column_name: 'revert_incident_id', data_type: 'uuid' },
        { table_name: 'autonomy_global_control', column_name: 'rollout_stage', data_type: 'character varying' },
      ]);

      const fks = await client.query(
        `SELECT conname, confrelid::regclass::text AS target
           FROM pg_constraint
          WHERE conrelid = 'autonomy_decisions'::regclass
            AND contype = 'f'
            AND conname IN (
              'autonomy_decisions_merge_queue_id_fkey',
              'autonomy_decisions_revert_incident_id_fkey'
            )
          ORDER BY conname`
      );
      expect(fks.rows).toEqual([
        { conname: 'autonomy_decisions_merge_queue_id_fkey', target: 'merge_queue' },
        { conname: 'autonomy_decisions_revert_incident_id_fkey', target: 'merge_incidents' },
      ]);

      const widened = await roleCheckDefs(client);
      expect(Object.keys(widened)).toHaveLength(3);
      for (const name of ROLE_CHECKS) {
        expect(widened[name]).toContain('merger');
      }

      const modelColumn = await client.query(
        `SELECT is_nullable
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'agent_runtimes'
            AND column_name = 'model_id'`
      );
      expect(modelColumn.rows[0].is_nullable).toBe('NO');

      // Rollback removes the canary storage and restores the closed checks.
      await client.query(rollback);
      const afterRollback = await client.query(
        `SELECT table_name
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])`,
        [['autonomy_canary_evidence', 'autonomy_canary_projects']]
      );
      expect(afterRollback.rows).toHaveLength(0);

      const restored = await roleCheckDefs(client);
      expect(Object.keys(restored)).toHaveLength(3);
      for (const name of ROLE_CHECKS) {
        expect(restored[name]).not.toContain('merger');
      }
      const droppedColumn = await client.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'autonomy_global_control'
            AND column_name = 'rollout_stage'`
      );
      expect(droppedColumn.rows).toHaveLength(0);

      // Re-apply cleanly after rollback.
      await client.query(migration);
      const reapplied = await client.query(
        `SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = 'autonomy_canary_evidence'`
      );
      expect(reapplied.rows).toHaveLength(1);
      await client.query(rollback);
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
});

const ALLOW_MIGRATION = path.join(__dirname, '../../migrations/086_autonomy_allow_decision.sql');
const ALLOW_ROLLBACK = path.join(
  __dirname, '../../migrations/086_autonomy_allow_decision_rollback.sql');

describe('fg-139 migration 086 on real PostgreSQL', () => {
  test('allows the allow decision and restores the vocabulary on rollback', async () => {
    const migration = fs.readFileSync(ALLOW_MIGRATION, 'utf8');
    const rollback = fs.readFileSync(ALLOW_ROLLBACK, 'utf8');
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(rollback);
      await client.query(migration);
      const def = async () => {
        const { rows } = await client.query(
          `SELECT pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE conname = 'autonomy_decisions_decision_check'`
        );
        return rows[0]?.definition || '';
      };
      expect(await def()).toContain("'allow'");
      await client.query(rollback);
      expect(await def()).not.toContain("'allow'");
      await client.query(migration);
      expect(await def()).toContain("'allow'");
      await client.query(rollback);
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
});
