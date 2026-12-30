const fs = require('fs');
const path = require('path');
const AutonomyPolicyService = require('../../services/AutonomyPolicyService');

const MIGRATION = path.join(__dirname, '../../migrations/084_autonomy_policy.sql');
const ROLLBACK = path.join(__dirname, '../../migrations/084_autonomy_policy_rollback.sql');

describe('fg-52/fg-163 autonomy policy on real PostgreSQL', () => {
  test('FR1 persists and audits per-project override values', async () => {
    const stamp = `${Date.now()}-${Math.random()}`;
    const user = await global.db.query(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, 'hash', 'Policy Override Test', 'project_admin') RETURNING id`,
      [`policy-override-${stamp}@example.test`]
    );
    const project = await global.db.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
      [`Policy Override ${stamp}`, user.rows[0].id]
    );
    const userId = user.rows[0].id;
    const projectId = project.rows[0].id;
    try {
      const updated = await AutonomyPolicyService.updateProjectPolicy(projectId, {
        mode: 'shadow',
        maxEffort: 20,
        maxRisk: 15,
        minConfidence: 0.9,
        additionalRequiredGates: ['lint', 'LINT', 'unit'],
        maxReviewRounds: 2,
        maxAutoMergesPerDay: 3,
        requireTests: false,
        maxFiles: 6,
        maxChangedLines: 120,
      }, { actorType: 'human', actorId: userId, reason: 'fg-163 integration' });
      expect(updated).toMatchObject({
        mode: 'shadow',
        maxEffort: 20,
        maxRisk: 15,
        minConfidence: 0.9,
        additionalRequiredGates: ['lint', 'unit'],
        maxReviewRounds: 2,
        maxAutoMergesPerDay: 3,
        requireTests: false,
        maxFiles: 6,
        maxChangedLines: 120,
      });

      const fetched = await AutonomyPolicyService.getProjectPolicy(projectId);
      expect(fetched).toMatchObject({
        mode: 'shadow',
        additionalRequiredGates: ['lint', 'unit'],
        maxChangedLines: 120,
      });

      const audit = await global.db.query(
        `SELECT previous_policy, new_policy, actor_type, actor_id, reason
           FROM autonomy_policy_changes
          WHERE project_id = $1
          ORDER BY created_at DESC LIMIT 1`,
        [projectId]
      );
      expect(audit.rows[0]).toMatchObject({
        actor_type: 'human',
        actor_id: String(userId),
        reason: 'fg-163 integration',
      });
      expect(audit.rows[0].new_policy).toMatchObject({
        maxEffort: 20,
        additionalRequiredGates: ['lint', 'unit'],
        requireTests: false,
        maxChangedLines: 120,
      });
    } finally {
      await global.db.query('DELETE FROM autonomy_policy_changes WHERE project_id = $1', [projectId]);
      await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
      await global.db.query('DELETE FROM users WHERE id = $1', [userId]);
    }
  });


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
