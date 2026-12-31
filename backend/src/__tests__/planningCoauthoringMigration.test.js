const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/108_planning_coauthoring.sql');
const ROLLBACK = path.join(__dirname, '../migrations/108_planning_coauthoring_rollback.sql');

describe('fg-182 migration 108_planning_coauthoring', () => {
  test('FR5/NFR3 migration is registered after 098 with a rollback sibling', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('108_planning_coauthoring.sql');
    expect(names.indexOf('108_planning_coauthoring.sql'))
      .toBeGreaterThan(names.indexOf('098_work_orchestration.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR1/FR3 migration adds bounded refinement/draft storage and append-only audit safely', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS project_intake_refinements');
    expect(sql).toContain("CHECK (status IN ('generating', 'proposed', 'applied', 'discarded', 'failed'))");
    expect(sql).toContain('CHECK (char_length(feedback) BETWEEN 1 AND 4000)');
    expect(sql).toContain('CONSTRAINT uq_project_intake_refinements_turn UNIQUE (proposal_id, turn_number)');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS project_intake_refinement_events');
    expect(sql).toContain('project_intake_refinement_events_append_only');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS ticket_planning_drafts');
    expect(sql).toContain("CHECK (status IN ('draft', 'applied', 'discarded'))");
    expect(sql).toContain('CHECK (char_length(content) BETWEEN 1 AND 50000)');
    expect(sql).not.toContain('DROP TABLE');
  });

  test('FR4/NFR3 rollback removes only the additive fg-182 objects', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TABLE IF EXISTS ticket_planning_drafts');
    expect(rollback).toContain('DROP TRIGGER IF EXISTS trg_project_intake_refinement_events_append_only');
    expect(rollback).toContain('DROP FUNCTION IF EXISTS project_intake_refinement_events_append_only()');
    expect(rollback).toContain('DROP TABLE IF EXISTS project_intake_refinement_events');
    expect(rollback).toContain('DROP TABLE IF EXISTS project_intake_refinements');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS project_intake_proposals');
    expect(rollback).not.toMatch(/DROP TABLE IF EXISTS ticket_planning\s/);
    expect(rollback).not.toContain('DROP TABLE IF EXISTS tickets');
  });
});
