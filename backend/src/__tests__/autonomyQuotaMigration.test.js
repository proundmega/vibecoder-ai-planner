const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(
  __dirname,
  '../migrations/094_autonomy_merge_quota_reservations.sql'
);
const ROLLBACK = path.join(
  __dirname,
  '../migrations/094_autonomy_merge_quota_reservations_rollback.sql'
);

describe('fg-139 D3 migration 094_autonomy_merge_quota_reservations', () => {
  test('is registered after 093 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('094_autonomy_merge_quota_reservations.sql');
    expect(names.indexOf('094_autonomy_merge_quota_reservations.sql'))
      .toBeGreaterThan(names.indexOf('093_autonomy_samples_cohorts.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('adds unique decision reservations, queue link and lookup indexes', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS autonomy_merge_quota_reservations');
    expect(sql).toContain('project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE');
    expect(sql).toContain('ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE');
    expect(sql).toContain('decision_id UUID NOT NULL UNIQUE');
    expect(sql).toContain('queue_id UUID REFERENCES merge_queue(id) ON DELETE CASCADE');
    expect(sql).toContain('idx_autonomy_merge_quota_project_reserved');
    expect(sql).toContain('idx_autonomy_merge_quota_queue');
    expect(sql).not.toContain('DROP TABLE');
  });

  test('rollback drops only the additive reservation objects', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TABLE IF EXISTS autonomy_merge_quota_reservations');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_autonomy_merge_quota_queue');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_autonomy_merge_quota_project_reserved');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS autonomy_decisions');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS merge_queue');
  });
});
