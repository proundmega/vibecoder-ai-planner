const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/098_work_orchestration.sql');
const ROLLBACK = path.join(__dirname, '../migrations/098_work_orchestration_rollback.sql');

describe('fg-40 migration 098_work_orchestration', () => {
  test('NFR3 migration is registered after 096 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('098_work_orchestration.sql');
    expect(names.indexOf('098_work_orchestration.sql'))
      .toBeGreaterThan(names.indexOf('096_ticket_archive.sql'));
    expect(names.filter((name) => name === '098_work_orchestration.sql')).toHaveLength(1);
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR2/FR3/FR4/FR8/FR9 migration adds bounded work and task-run storage', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS work_plans');
    expect(sql).toContain('UNIQUE (ticket_id, version)');
    expect(sql).toContain("CHECK (status IN (");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS work_tasks');
    expect(sql).toContain("role IN ('architect', 'builder', 'fixer', 'reviewer')");
    expect(sql).toContain("runtime_role IN ('planner', 'worker', 'reviewer')");
    expect(sql).toContain("CHECK (jsonb_typeof(depends_on) = 'array')");
    expect(sql).toContain("CHECK (jsonb_typeof(write_scope) = 'array')");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS work_task_handoffs');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS work_task_approvals');
    expect(sql).toContain("decision IN ('approve', 'reject')");
    expect(sql).toContain('work_evidence_append_only');
    expect(sql).toContain("work.allow_evidence_purge");
    const handoffTable = sql.slice(
      sql.indexOf('CREATE TABLE IF NOT EXISTS work_task_handoffs'),
      sql.indexOf('CREATE OR REPLACE FUNCTION work_evidence_append_only')
    );
    expect(handoffTable).not.toContain('REFERENCES');
    expect(handoffTable).not.toContain('ON DELETE');
    const approvalTable = sql.slice(
      sql.indexOf('CREATE TABLE IF NOT EXISTS work_task_approvals'),
      sql.indexOf('CREATE TABLE IF NOT EXISTS harness_task_leases')
    );
    expect(approvalTable).not.toContain('REFERENCES');
    expect(approvalTable).not.toContain('ON DELETE');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS harness_task_leases');
    expect(sql).toContain('work_task_id UUID PRIMARY KEY REFERENCES work_tasks(id)');
    expect(sql).toContain('run_id UUID NOT NULL UNIQUE REFERENCES harness_runs(id)');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS work_task_id UUID');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS integration_head_sha');
    expect(sql).toContain("purpose IN ('build', 'fix', 'task')");
    expect(sql).toContain("(purpose = 'task' AND fix_request_id IS NULL AND work_task_id IS NOT NULL)");
    expect(sql).toContain('DROP INDEX IF EXISTS uq_pool_leases_active_ticket');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_task');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_harness_runs_active_task');
    expect(sql).toContain('AND work_task_id IS NULL');
    expect(sql).not.toContain('DROP TABLE');
    expect(sql).not.toContain('DROP COLUMN');
  });

  test('NFR3 rollback restores taskless constraints and removes only fg-40 objects', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DELETE FROM harness_runs WHERE purpose = \'task\'');
    expect(rollback).toContain('DROP TABLE IF EXISTS harness_task_leases');
    expect(rollback).toContain('DROP TABLE IF EXISTS work_task_handoffs');
    expect(rollback).toContain('DROP TABLE IF EXISTS work_task_approvals');
    expect(rollback).toContain('DROP TABLE IF EXISTS work_tasks');
    expect(rollback).toContain('DROP TABLE IF EXISTS work_plans');
    expect(rollback).toContain('DROP TRIGGER IF EXISTS trg_work_task_handoffs_append_only');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS work_evidence_append_only()');
    expect(rollback).toContain("CHECK (purpose IN ('build', 'fix'))");
    expect(rollback).toContain('DROP COLUMN IF EXISTS work_task_id');
    expect(rollback).toContain('DROP COLUMN IF EXISTS integration_head_sha');
    expect(rollback).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_harness_runs_active_ticket');
    expect(rollback).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_ticket');
    // Multiple active task leases for one ticket must be terminated before the
    // unfiltered unique active-ticket index is recreated.
    expect(rollback).toContain('UPDATE pool_leases');
    expect(rollback).toContain("SET state = 'cancelled'");
    expect(rollback).toContain('ORCHESTRATION_ROLLBACK');
    expect(rollback.indexOf('UPDATE pool_leases'))
      .toBeLessThan(rollback.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_ticket'));
    for (const forbidden of [
      'DROP TABLE IF EXISTS tickets',
      'DROP TABLE IF EXISTS projects',
      'DROP TABLE IF EXISTS agent_runtimes',
      'DROP TABLE IF EXISTS harness_runs',
      'DROP TABLE IF EXISTS pool_leases',
    ]) {
      expect(rollback).not.toContain(forbidden);
    }
  });
});
