// FR1 / NFR1 (fg-170)
const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/102_qa_signals.sql');
const ROLLBACK = path.join(__dirname, '../migrations/102_qa_signals_rollback.sql');

describe('fg-170 migration 102_qa_signals', () => {
  test('is registered after 098 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('102_qa_signals.sql');
    expect(names.indexOf('102_qa_signals.sql'))
      .toBeGreaterThan(names.indexOf('098_work_orchestration.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('adds the ticket bug-fix signal and QA retry/quarantine schema', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS is_bug_fix BOOLEAN');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS failure_streak INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS qa_quarantines');
    expect(sql).toContain('UNIQUE (ticket_id, head_sha)');
    expect(sql).toContain('idx_qa_quarantines_active');
  });

  test('rollback drops only the additive fg-170 objects', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TABLE IF EXISTS qa_quarantines');
    expect(rollback).toContain('DROP COLUMN IF EXISTS is_bug_fix');
    expect(rollback).toContain('DROP COLUMN IF EXISTS retry_count');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS qa_verifications');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS tickets');
  });
});
