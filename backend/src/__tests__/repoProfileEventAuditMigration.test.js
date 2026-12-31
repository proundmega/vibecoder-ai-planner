const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/101_repo_profile_event_audit.sql');
const ROLLBACK = path.join(__dirname, '../migrations/101_repo_profile_event_audit_rollback.sql');

describe('fg-169 migration 101_repo_profile_event_audit', () => {
  test('FR1/NFR2: is registered once after 098 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('101_repo_profile_event_audit.sql');
    expect(names.filter((name) => name === '101_repo_profile_event_audit.sql'))
      .toHaveLength(1);
    expect(names.indexOf('101_repo_profile_event_audit.sql'))
      .toBeGreaterThan(names.indexOf('098_work_orchestration.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR2/FR4/NFR1: drops cascading FKs, bounds rows and adds the append-only guard', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS repo_profile_events_project_id_fkey');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS repo_profile_events_profile_id_fkey');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS repo_profile_events_actor_id_fkey');
    expect(sql).toContain('repo_profile_events_project_scope_check');
    expect(sql).toContain('CHECK (project_id > 0)');
    expect(sql).toContain('CHECK (actor_id IS NULL OR actor_id > 0)');
    expect(sql).toContain('version <= 1000000');
    expect(sql).toContain("from_status IN ('draft', 'active', 'inactive')");
    expect(sql).toContain("jsonb_typeof(metadata) = 'object'");
    expect(sql).toContain('octet_length(metadata::text) <= 16384');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_repo_profile_events_created_at');
    expect(sql).toContain('repo_profile_events is append-only');
    expect(sql).toContain("repo_profile.allow_event_purge");
    expect(sql).toContain('rows may only be removed by retention');
    expect(sql).toContain('trigger');
    expect(sql).not.toContain('DROP TABLE');
    expect(sql).not.toContain('DROP COLUMN');
  });

  test('NFR2: rollback removes audit hardening and restores the 067 foreign keys', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TRIGGER IF EXISTS trg_repo_profile_events_append_only');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS repo_profile_events_append_only()');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_repo_profile_events_created_at');
    for (const constraint of [
      'repo_profile_events_metadata_check',
      'repo_profile_events_status_check',
      'repo_profile_events_version_check',
      'repo_profile_events_actor_check',
      'repo_profile_events_project_scope_check',
    ]) {
      expect(rollback).toContain(`DROP CONSTRAINT IF EXISTS ${constraint}`);
    }
    expect(rollback).toContain('repo_profile_events_project_id_fkey');
    expect(rollback).toContain('FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE');
    expect(rollback).toContain('repo_profile_events_profile_id_fkey');
    expect(rollback).toContain('FOREIGN KEY (profile_id) REFERENCES repo_profiles(id) ON DELETE SET NULL');
    expect(rollback).toContain('repo_profile_events_actor_id_fkey');
    expect(rollback).toContain('FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL');
    expect(rollback).not.toContain('DROP TABLE');
  });
});
