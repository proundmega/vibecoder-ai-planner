const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/092_pool_leases.sql');
const ROLLBACK = path.join(__dirname, '../migrations/092_pool_leases_rollback.sql');

describe('fg-155 migration 092_pool_leases', () => {
  test('NFR3 migration is registered after 091 with a rollback sibling', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('092_pool_leases.sql');
    expect(names.indexOf('092_pool_leases.sql'))
      .toBeGreaterThan(names.indexOf('091_project_intake_proposals.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR2/FR3 migration adds bounded lease/token/event storage safely', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS pool_leases');
    expect(sql).toContain("CHECK (state IN (");
    expect(sql).toContain("'queued', 'spawning', 'running', 'cleanup'");
    expect(sql).toContain("'succeeded', 'failed', 'cancelled', 'expired'");
    expect(sql).toContain('token_hash CHAR(64)');
    expect(sql).toContain('token_expires_at TIMESTAMPTZ');
    expect(sql).toContain('lease_expires_at TIMESTAMPTZ');
    expect(sql).toContain('cleanup_attempts INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain("CHECK (jsonb_typeof(metadata) = 'object')");
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_ticket');
    expect(sql).toContain("WHERE state IN ('queued', 'spawning', 'running')");
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_token_hash');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS pool_lease_events');
    expect(sql).toContain('pool_lease_events_append_only');
    expect(sql).toContain("pool.allow_event_purge");
    const eventsTable = sql.slice(
      sql.indexOf('CREATE TABLE IF NOT EXISTS pool_lease_events'),
      sql.indexOf('CREATE INDEX IF NOT EXISTS idx_pool_lease_events_lease_created')
    );
    expect(eventsTable).not.toContain('REFERENCES');
    expect(eventsTable).not.toContain('ON DELETE');
    expect(sql).not.toContain('DROP TABLE');
    expect(sql).not.toContain('DROP COLUMN');
  });

  test('NFR3 rollback removes only the additive pool objects', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TRIGGER IF EXISTS trg_pool_lease_events_append_only');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS pool_lease_events_append_only()');
    expect(rollback).toContain('DROP TABLE IF EXISTS pool_lease_events');
    expect(rollback).toContain('DROP TABLE IF EXISTS pool_leases');
    expect(rollback).toContain('DROP INDEX IF EXISTS uq_pool_leases_active_ticket');
    for (const forbidden of [
      'DROP TABLE IF EXISTS tickets',
      'DROP TABLE IF EXISTS projects',
      'DROP TABLE IF EXISTS agent_runtimes',
      'DROP TABLE IF EXISTS harness_runs',
    ]) {
      expect(rollback).not.toContain(forbidden);
    }
  });
});
