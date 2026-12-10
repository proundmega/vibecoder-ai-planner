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

  test('registers the waiver permission migration and its rollback', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('080_ticket_traceability_waiver.sql');
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/080_ticket_traceability_waiver.sql'),
      'utf8'
    );
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/080_ticket_traceability_waiver_rollback.sql'),
      'utf8'
    );
    expect(sql).toContain('TICKET_TRACEABILITY_WAIVE');
    expect(sql).toContain("r.name IN ('project_admin', 'super_admin')");
    expect(rollback).toContain('TICKET_TRACEABILITY_WAIVE');
  });

  test('drops the events ticket FK so the gate audit does not wait on the row lock', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('081_ticket_trace_events_no_ticket_fk.sql');
    expect(names.indexOf('081_ticket_trace_events_no_ticket_fk.sql')).toBeGreaterThan(
      names.indexOf('080_ticket_traceability_waiver.sql')
    );
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/081_ticket_trace_events_no_ticket_fk.sql'),
      'utf8'
    );
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/081_ticket_trace_events_no_ticket_fk_rollback.sql'),
      'utf8'
    );
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS ticket_requirement_trace_events_ticket_id_fkey');
    expect(rollback).toContain('FOREIGN KEY (ticket_id) REFERENCES tickets(id)');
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
