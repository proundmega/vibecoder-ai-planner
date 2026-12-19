const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(
  __dirname,
  '../migrations/093_autonomy_samples_cohorts.sql'
);
const ROLLBACK = path.join(
  __dirname,
  '../migrations/093_autonomy_samples_cohorts_rollback.sql'
);

describe('fg-156 migration 093_autonomy_samples_cohorts', () => {
  test('NFR3 migration is registered after 092 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('093_autonomy_samples_cohorts.sql');
    expect(names.indexOf('093_autonomy_samples_cohorts.sql'))
      .toBeGreaterThan(names.indexOf('092_pool_leases.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR1/FR2/FR3 additive storage adds template/cohort/pause/sample/audit schema safely', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    for (const table of [
      'autonomy_rollout_cohorts',
      'autonomy_rollout_cohort_projects',
      'autonomy_rollout_pauses',
      'autonomy_sample_reviews',
      'autonomy_audit_events',
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS policy_template VARCHAR(32)");
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS template_enabled BOOLEAN');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS sample_rate NUMERIC(5,2)');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS risk_tier VARCHAR(16)');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS evidence_snapshot JSONB');
    expect(sql).toContain('autonomy_decisions_evidence_snapshot_check');
    expect(sql).toContain('autonomy_rollout_cohorts');
    expect(sql).toContain('percentage >= 0 AND percentage <= 100');
    expect(sql).toContain('uq_autonomy_pause_active_project');
    expect(sql).toContain("CHECK (status IN ('pending', 'confirmed', 'vetoed', 'expired'))");
    expect(sql).toContain('selection_hash CHAR(64)');
    expect(sql).toContain('autonomy_sample_reviews_guard');
    expect(sql).toContain('autonomy_sample_reviews is append-only');
    expect(sql).toContain('autonomy_audit_events_append_only');
    expect(sql).toContain("autonomy.allow_audit_purge");
    expect(sql).not.toContain('DROP TABLE');

    // Append-only sample/audit/decision event history must not cascade on
    // parent deletion (the guard rejects deletes/updates).
    const sampleTable = sql.slice(
      sql.indexOf('CREATE TABLE IF NOT EXISTS autonomy_sample_reviews'),
      sql.indexOf('CREATE ROLE') > -1
        ? sql.indexOf('CREATE ROLE')
        : sql.indexOf('CREATE INDEX IF NOT EXISTS idx_autonomy_sample_reviews_project_status')
    );
    expect(sampleTable).not.toContain('REFERENCES');
    const auditTable = sql.slice(
      sql.indexOf('CREATE TABLE IF NOT EXISTS autonomy_audit_events'),
      sql.indexOf('CREATE INDEX IF NOT EXISTS idx_autonomy_audit_events_project_created')
    );
    expect(auditTable).not.toContain('REFERENCES');
  });

  test('NFR3 rollback removes only additive objects and preserves fg-52/fg-139 tables', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TABLE IF EXISTS autonomy_sample_reviews');
    expect(rollback).toContain('DROP TABLE IF EXISTS autonomy_rollout_pauses');
    expect(rollback).toContain('DROP TABLE IF EXISTS autonomy_rollout_cohort_projects');
    expect(rollback).toContain('DROP TABLE IF EXISTS autonomy_rollout_cohorts');
    expect(rollback).toContain('DROP TABLE IF EXISTS autonomy_audit_events');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS autonomy_sample_reviews_guard()');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS autonomy_audit_events_append_only()');
    expect(rollback).toContain('DROP COLUMN IF EXISTS policy_template');
    expect(rollback).toContain('DROP COLUMN IF EXISTS risk_tier');
    expect(rollback).toContain('DROP COLUMN IF EXISTS evidence_snapshot');
    expect(rollback).toContain('DROP CONSTRAINT IF EXISTS autonomy_decisions_evidence_snapshot_check');
    for (const forbidden of [
      'DROP TABLE IF EXISTS project_autonomy_policies',
      'DROP TABLE IF EXISTS autonomy_decisions',
      'DROP TABLE IF EXISTS autonomy_canary_evidence',
      'DROP TABLE IF EXISTS autonomy_canary_projects',
      'DROP TABLE IF EXISTS merge_incidents',
    ]) {
      expect(rollback).not.toContain(forbidden);
    }
  });
});
