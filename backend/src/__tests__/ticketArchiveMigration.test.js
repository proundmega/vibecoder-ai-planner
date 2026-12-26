const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/096_ticket_archive.sql');
const ROLLBACK = path.join(__dirname, '../migrations/096_ticket_archive_rollback.sql');

describe('UX-3 migration 096_ticket_archive', () => {
  test('is registered after 094 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('096_ticket_archive.sql');
    expect(names.indexOf('096_ticket_archive.sql'))
      .toBeGreaterThan(names.indexOf('094_autonomy_merge_quota_reservations.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('adds the archived_at column and project index', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_tickets_project_archived');
    expect(sql).not.toContain('DROP COLUMN');
  });

  test('rollback removes only the archive index and column', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_tickets_project_archived');
    expect(rollback).toContain('ALTER TABLE tickets DROP COLUMN IF EXISTS archived_at');
    expect(rollback).not.toContain('DROP TABLE');
  });
});
