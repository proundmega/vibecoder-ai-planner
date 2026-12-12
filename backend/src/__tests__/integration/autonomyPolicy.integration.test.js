const fs = require('fs');
const path = require('path');

const MIGRATION = path.join(__dirname, '../../migrations/084_autonomy_policy.sql');
const ROLLBACK = path.join(__dirname, '../../migrations/084_autonomy_policy_rollback.sql');

describe('fg-52 migration 084 on real PostgreSQL', () => {
  test('applies, rolls back and re-applies inside a transaction', async () => {
    const migration = fs.readFileSync(MIGRATION, 'utf8');
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      // Start from a clean slate for this transaction; the outer database is
      // restored by the final ROLLBACK.
      await client.query(rollback);
      await client.query(migration);

      const tables = await client.query(
        `SELECT table_name
           FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])
          ORDER BY table_name`,
        [[
          'autonomy_decisions', 'autonomy_global_control',
          'autonomy_policy_changes', 'project_autonomy_policies',
          'ticket_assessments', 'ticket_spec_reviews',
        ]]
      );
      expect(tables.rows.map(row => row.table_name)).toEqual([
        'autonomy_decisions', 'autonomy_global_control',
        'autonomy_policy_changes', 'project_autonomy_policies',
        'ticket_assessments', 'ticket_spec_reviews',
      ]);

      const constraints = await client.query(
        `SELECT conname
           FROM pg_constraint
          WHERE conrelid = 'autonomy_policy_changes'::regclass
          ORDER BY conname`
      );
      const names = constraints.rows.map(row => row.conname);
      expect(names).toEqual(expect.arrayContaining([
        'autonomy_policy_changes_scope_check',
        'autonomy_policy_changes_scope_target_check',
      ]));

      const roundIndex = await client.query(
        `SELECT indexname
           FROM pg_indexes
          WHERE tablename = 'ticket_spec_reviews'
            AND indexname = 'uq_ticket_spec_reviews_revision_round'`
      );
      expect(roundIndex.rows).toHaveLength(1);

      const control = await client.query(
        'SELECT kill_switch FROM autonomy_global_control WHERE id = TRUE'
      );
      expect(control.rows[0].kill_switch).toBe(false);

      // The migration is idempotent enough to re-run after its rollback.
      await client.query(rollback);
      await client.query(migration);
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
});
