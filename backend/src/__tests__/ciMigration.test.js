const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/088_ci_jenkins.sql');
const ROLLBACK = path.join(__dirname, '../migrations/088_ci_jenkins_rollback.sql');

describe('fg-140 migration 088_ci_jenkins', () => {
  test('FR1/NFR6 migration is registered in apply.js after 087', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('088_ci_jenkins.sql');
    expect(names.indexOf('088_ci_jenkins.sql')).toBeGreaterThan(names.indexOf('087_eval_harness.sql'));
  });

  test('creates project config, builds, nullable audit events and webhook replay tables', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS project_ci_configs');
    expect(sql).toContain('required_check BOOLEAN NOT NULL DEFAULT TRUE');
    expect(sql).toContain('webhook_secret_encrypted TEXT');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS ci_builds');
    expect(sql).toContain('ci_builds_one_active_head');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS ci_audit_events');
    expect(sql).toContain('ticket_id BIGINT REFERENCES tickets(id) ON DELETE SET NULL');
    expect(sql).toContain('build_id UUID REFERENCES ci_builds(id) ON DELETE SET NULL');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS ci_webhook_deliveries');
    expect(sql).toContain('CONSTRAINT ci_webhook_delivery_unique UNIQUE (project_id, delivery_id)');
  });

  test('rollback drops only the fg-140 tables and their indexes', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    for (const table of [
      'ci_webhook_deliveries', 'ci_audit_events', 'ci_builds', 'project_ci_configs',
    ]) {
      expect(rollback).toContain(`DROP TABLE IF EXISTS ${table}`);
    }
    expect(rollback).toContain('DROP INDEX IF EXISTS ci_builds_one_active_head');
    expect(rollback).not.toContain('project_repos');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS tickets');
  });
});
