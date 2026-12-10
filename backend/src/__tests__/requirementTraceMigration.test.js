const fs = require('fs');
const path = require('path');

jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }), connect: jest.fn() },
}));

const { SQL_FILES } = require('../migrations/apply');

describe('migration 079 requirement trace', () => {
  test('is registered after 078', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('079_ticket_requirement_trace.sql');
    expect(names.indexOf('079_ticket_requirement_trace.sql')).toBeGreaterThan(
      names.indexOf('078_post_merge_smoke.sql')
    );
  });

  test('creates both tables, the per-head unique index and the run_id index', () => {
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/079_ticket_requirement_trace.sql'),
      'utf8'
    );
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS ticket_requirement_trace');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS ticket_requirement_trace_events');
    expect(sql).toContain('idx_requirement_trace_head');
    expect(sql).toContain('(ticket_id, requirement_id, evidence_sha)');
    expect(sql).toContain('idx_requirement_trace_events_run');
    // 057 drops `agents`; a FK from this table would make the clean cut fail.
    expect(sql).not.toContain('REFERENCES agents');
  });

  test('ships a rollback that removes both tables', () => {
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/079_ticket_requirement_trace_rollback.sql'),
      'utf8'
    );
    expect(rollback).toContain('DROP TABLE IF EXISTS ticket_requirement_trace_events');
    expect(rollback).toContain('DROP TABLE IF EXISTS ticket_requirement_trace');
  });
});
