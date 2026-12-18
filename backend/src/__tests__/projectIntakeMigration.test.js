const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/091_project_intake_proposals.sql');
const ROLLBACK = path.join(
  __dirname,
  '../migrations/091_project_intake_proposals_rollback.sql'
);

describe('fg-154 migration 091_project_intake_proposals', () => {
  test('FR3/NFR3 migration is registered after 090 with a rollback sibling', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('091_project_intake_proposals.sql');
    expect(names.indexOf('091_project_intake_proposals.sql'))
      .toBeGreaterThan(names.indexOf('090_review_attestation_gate.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR1/FR3 migration adds bounded proposal/event storage and ticket links safely', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS project_intake_proposals');
    expect(sql).toContain("char_length(idea) BETWEEN 1 AND 10000");
    expect(sql).toContain('CHECK (status IN (\'generating\', \'draft\', \'failed\', \'approved\', \'rejected\'))');
    expect(sql).toContain('CHECK (jsonb_typeof(items) = \'array\')');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS project_intake_events');
    expect(sql).toContain('project_intake_events_append_only');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS intake_proposal_id UUID');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS intake_item_index INTEGER');
    expect(sql).not.toContain('DROP TABLE');
  });

  test('FR3/NFR3 rollback removes only the additive proposal/event/ticket-link objects', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP COLUMN IF EXISTS intake_item_index');
    expect(rollback).toContain('DROP COLUMN IF EXISTS intake_proposal_id');
    expect(rollback).toContain('DROP TRIGGER IF EXISTS trg_project_intake_events_append_only');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS project_intake_events_append_only()');
    expect(rollback).toContain('DROP TABLE IF EXISTS project_intake_events');
    expect(rollback).toContain('DROP TABLE IF EXISTS project_intake_proposals');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS tickets');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS projects');
  });
});
