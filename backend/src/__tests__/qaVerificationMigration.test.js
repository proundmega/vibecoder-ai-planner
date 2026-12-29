const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/097_qa_verifications.sql');
const ROLLBACK = path.join(__dirname, '../migrations/097_qa_verifications_rollback.sql');

describe('fg-159 migration 097_qa_verifications', () => {
  test('is registered after 096 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('097_qa_verifications.sql');
    expect(names.indexOf('097_qa_verifications.sql'))
      .toBeGreaterThan(names.indexOf('096_ticket_archive.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('creates the QA table with runtime FK, unique SHA and indexes', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS qa_verifications');
    expect(sql).toContain('claimed_by_runtime BIGINT REFERENCES agent_runtimes(id)');
    expect(sql).toContain('head_sha VARCHAR(64) NOT NULL');
    expect(sql).toContain('UNIQUE (ticket_id, head_sha)');
    expect(sql).toContain('CHECK (verdict IS NULL OR verdict IN');
    expect(sql).toContain('idx_qa_verifications_queue');
  });

  test('rollback drops only the QA table and indexes', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TABLE IF EXISTS qa_verifications');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_qa_verifications_queue');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS tickets');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS repo_profiles');
  });
});
