const fs = require('fs');
const path = require('path');

const ROLLBACK = path.join(
  __dirname, '../../migrations/098_work_orchestration_rollback.sql');
const MIGRATION = path.join(
  __dirname, '../../migrations/098_work_orchestration.sql');

describe('fg-40 migration 098 rollback on real PostgreSQL', () => {
  test('rollback with multiple active task leases for one ticket succeeds', async () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    const migration = fs.readFileSync(MIGRATION, 'utf8');
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      const stamp = `${Date.now()}-${Math.random()}`;
      const user = await client.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, 'hash', 'Rollback Test', 'project_admin') RETURNING id`,
        [`work-rollback-${stamp}@example.test`]
      );
      const project = await client.query(
        'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
        [`Work Rollback ${stamp}`, user.rows[0].id]
      );
      const ticket = await client.query(
        `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
         VALUES ($1, 'Rollback', 'rollback fixture', 'in_progress', 'in_progress', $2)
         RETURNING id`,
        [project.rows[0].id, user.rows[0].id]
      );
      const plan = await client.query(
        `INSERT INTO work_plans
           (project_id, ticket_id, version, status, graph, checksum)
         VALUES ($1, $2, 1, 'running', '{"tasks":[]}'::jsonb, $3)
         RETURNING id`,
        [project.rows[0].id, ticket.rows[0].id, 'a'.repeat(64)]
      );
      const taskIds = [];
      for (const [index, key] of ['a', 'b'].entries()) {
        const task = await client.query(
          `INSERT INTO work_tasks
             (plan_id, project_id, ticket_id, task_key, position, role, runtime_role,
              title, write_scope, branch, status, attempts)
           VALUES ($1, $2, $3, $4, $5, 'builder', 'worker', $6,
                   '["backend/**"]'::jsonb, $7, 'running', 1)
           RETURNING id`,
          [
            plan.rows[0].id, project.rows[0].id, ticket.rows[0].id, key, index,
            `Task ${key}`, `vibecode/ticket-${ticket.rows[0].id}/1/${key}`,
          ]
        );
        taskIds.push(task.rows[0].id);
        await client.query(
          `INSERT INTO pool_leases
             (project_id, ticket_id, work_task_id, role, state, metadata)
           VALUES ($1, $2, $3, 'worker', 'running', '{}'::jsonb)`,
          [project.rows[0].id, ticket.rows[0].id, task.rows[0].id]
        );
      }
      // The two active task leases for one ticket make the old unfiltered
      // unique index invalid until the rollback terminates them.
      await client.query(rollback);

      const leases = await client.query(
        `SELECT state, error_code FROM pool_leases
          WHERE ticket_id = $1 ORDER BY created_at`,
        [ticket.rows[0].id]
      );
      expect(leases.rows).toEqual([
        { state: 'cancelled', error_code: 'ORCHESTRATION_ROLLBACK' },
        { state: 'cancelled', error_code: 'ORCHESTRATION_ROLLBACK' },
      ]);
      const index = await client.query(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'uq_pool_leases_active_ticket'`
      );
      expect(index.rows).toHaveLength(1);
      const column = await client.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'tickets'
            AND column_name = 'integration_head_sha'`
      );
      expect(column.rows).toHaveLength(0);
      const tables = await client.query(
        `SELECT to_regclass('public.work_tasks') AS work_tasks,
                to_regclass('public.work_plans') AS work_plans`
      );
      expect(tables.rows[0]).toEqual({ work_tasks: null, work_plans: null });

      // Re-apply works cleanly in the same transaction after rollback.
      await client.query(migration);
      const reapplied = await client.query(
        `SELECT to_regclass('public.work_tasks') AS work_tasks,
                to_regclass('public.work_plans') AS work_plans`
      );
      expect(reapplied.rows[0]).toEqual({
        work_tasks: 'work_tasks',
        work_plans: 'work_plans',
      });
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });
});
