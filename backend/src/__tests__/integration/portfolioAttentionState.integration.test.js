const fs = require('fs');
const path = require('path');

const MIGRATION = path.join(
  __dirname, '../../migrations/107_portfolio_attention_state.sql');
const ROLLBACK = path.join(
  __dirname, '../../migrations/107_portfolio_attention_state_rollback.sql');

describe('fg-181 migration 107 rollback on real PostgreSQL', () => {
  test('apply, constraints, idempotent upsert and rollback round-trip', async () => {
    const migration = fs.readFileSync(MIGRATION, 'utf8');
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      const stamp = `${Date.now()}-${Math.random()}`;
      const user = await client.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, 'hash', 'Portfolio State Test', 'project_admin') RETURNING id`,
        [`portfolio-state-${stamp}@example.test`]
      );
      const project = await client.query(
        'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
        [`Portfolio State ${stamp}`, user.rows[0].id]
      );
      const userId = user.rows[0].id;
      const projectId = project.rows[0].id;

      await client.query(
        `INSERT INTO portfolio_attention_states
           (user_id, attention_id, project_id, item_type, state)
         VALUES ($1, 'approval:10', $2, 'approval', 'unread')`,
        [userId, projectId]
      );
      await client.query(
        `INSERT INTO portfolio_attention_states
           (user_id, attention_id, project_id, item_type, state)
         VALUES ($1, 'approval:10', $2, 'approval', 'dismissed')
         ON CONFLICT (user_id, attention_id) DO UPDATE SET state = EXCLUDED.state`,
        [userId, projectId]
      );
      const state = await client.query(
        `SELECT state FROM portfolio_attention_states
          WHERE user_id = $1 AND attention_id = 'approval:10'`,
        [userId]
      );
      expect(state.rows).toEqual([{ state: 'dismissed' }]);

      await client.query('SAVEPOINT invalid_state');
      await expect(client.query(
        `INSERT INTO portfolio_attention_states
           (user_id, attention_id, project_id, item_type, state)
         VALUES ($1, 'approval:11', $2, 'approval', 'invalid')`,
        [userId, projectId]
      )).rejects.toMatchObject({ code: '23514' });
      await client.query('ROLLBACK TO SAVEPOINT invalid_state');

      const view = await client.query(
        `INSERT INTO portfolio_saved_views (user_id, name, filters)
         VALUES ($1, 'Critical', '{"severity":"critical"}'::jsonb)
         ON CONFLICT (user_id, name) DO UPDATE SET filters = EXCLUDED.filters
         RETURNING name, filters`,
        [userId]
      );
      expect(view.rows).toEqual([{ name: 'Critical', filters: { severity: 'critical' } }]);

      await client.query(rollback);
      const dropped = await client.query(
        `SELECT to_regclass('public.portfolio_attention_states') AS states,
                to_regclass('public.portfolio_saved_views') AS views`
      );
      expect(dropped.rows[0]).toEqual({ states: null, views: null });

      await client.query(migration);
      const reapplied = await client.query(
        `SELECT to_regclass('public.portfolio_attention_states') AS states,
                to_regclass('public.portfolio_saved_views') AS views`
      );
      expect(reapplied.rows[0]).toEqual({
        states: 'portfolio_attention_states',
        views: 'portfolio_saved_views',
      });
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });
});
