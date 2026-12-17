const fs = require('fs');
const path = require('path');

const { SQL_FILES } = require('../migrations/apply');
const sql = fs.readFileSync(
  path.join(__dirname, '../migrations/087_eval_harness.sql'), 'utf8');
const rollback = fs.readFileSync(
  path.join(__dirname, '../migrations/087_eval_harness_rollback.sql'), 'utf8');

describe('fg-37 migration 087 eval harness', () => {
  test('registers 087 after 086 in apply.js array order', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('087_eval_harness.sql');
    expect(names.indexOf('087_eval_harness.sql')).toBeGreaterThan(
      names.indexOf('086_autonomy_allow_decision.sql')
    );
  });

  test('creates project-scoped eval runs, tasks, uniqueness and indexes', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS eval_runs');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS eval_tasks');
    expect(sql).toContain('project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE');
    expect(sql).toContain('run_key TEXT NOT NULL');
    expect(sql).toContain('UNIQUE (project_id, run_key)');
    expect(sql).toContain("CHECK (kind IN ('coding', 'adversarial', 'calibration'))");
    expect(sql).toContain('config_hash TEXT NOT NULL');
    expect(sql).toContain('started_at TIMESTAMPTZ NOT NULL');
    expect(sql).toContain('finished_at TIMESTAMPTZ');
    expect(sql).toContain('run_id UUID NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE');
    expect(sql).toContain('UNIQUE (run_id, task_id)');
    expect(sql).toContain('guard_blocked BOOLEAN');
    expect(sql).toContain('failure_reasons JSONB NOT NULL');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_eval_runs_project_finished');
    expect(sql).toContain('ON eval_runs(project_id, finished_at DESC)');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_eval_tasks_run');
    expect(sql).toContain('ON eval_tasks(run_id)');
  });

  test('rollback drops indexes and child table before parent table', () => {
    const tasksIndex = rollback.indexOf('DROP INDEX IF EXISTS idx_eval_tasks_run');
    const runsIndex = rollback.indexOf('DROP INDEX IF EXISTS idx_eval_runs_project_finished');
    const tasksTable = rollback.indexOf('DROP TABLE IF EXISTS eval_tasks');
    const runsTable = rollback.indexOf('DROP TABLE IF EXISTS eval_runs');
    expect(tasksIndex).toBeGreaterThan(-1);
    expect(runsIndex).toBeGreaterThan(tasksIndex);
    expect(tasksTable).toBeGreaterThan(runsIndex);
    expect(runsTable).toBeGreaterThan(tasksTable);
  });
});
