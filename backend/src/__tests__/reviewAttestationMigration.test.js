const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/090_review_attestation_gate.sql');
const ROLLBACK = path.join(__dirname, '../migrations/090_review_attestation_gate_rollback.sql');

describe('fg-151 migration 090_review_attestation_gate', () => {
  test('FR1/NFR2 migration is registered after 089 with a rollback sibling', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('090_review_attestation_gate.sql');
    expect(names.indexOf('090_review_attestation_gate.sql'))
      .toBeGreaterThan(names.indexOf('089_free_model_pricing.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR1 adds project review policy and reviewer identity columns safely', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('review_gate_mode TEXT NOT NULL DEFAULT \'enforce\'');
    expect(sql).toContain('review_require_distinct_session BOOLEAN NOT NULL DEFAULT TRUE');
    expect(sql).toContain('review_require_distinct_model BOOLEAN NOT NULL DEFAULT FALSE');
    expect(sql).toContain('review_require_agent_reviewer BOOLEAN NOT NULL DEFAULT TRUE');
    expect(sql).toContain("CHECK (review_gate_mode IN ('off', 'warn', 'enforce'))");
    expect(sql).toContain('reviewer_runtime_id BIGINT');
    expect(sql).toContain('REFERENCES agent_runtimes(id) ON DELETE SET NULL');
    expect(sql).toContain('reviewer_session_id TEXT');
    expect(sql).toContain('reviewer_kind TEXT');
    expect(sql).toContain("CHECK (reviewer_kind IS NULL OR reviewer_kind IN ('agent', 'human'))");
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS');
    expect(sql).toContain('ALTER TABLE merge_queue');
    expect(sql).toContain('external_merge BOOLEAN NOT NULL DEFAULT FALSE');
    expect(sql).toContain('ALTER TABLE tickets');
    expect(sql).not.toContain('DROP TABLE');
  });

  test('NFR2 rollback removes only the additive policy/identity objects', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP COLUMN IF EXISTS reviewer_runtime_id');
    expect(rollback).toContain('DROP COLUMN IF EXISTS reviewer_session_id');
    expect(rollback).toContain('DROP COLUMN IF EXISTS reviewer_kind');
    expect(rollback).toContain('DROP COLUMN IF EXISTS review_gate_mode');
    expect(rollback).toContain('DROP COLUMN IF EXISTS review_require_distinct_session');
    expect(rollback).toContain('DROP COLUMN IF EXISTS review_require_distinct_model');
    expect(rollback).toContain('DROP COLUMN IF EXISTS review_require_agent_reviewer');
    expect(rollback).toContain('DROP CONSTRAINT IF EXISTS projects_review_gate_mode_check');
    expect(rollback).toContain('DROP COLUMN IF EXISTS external_merge');
    expect(rollback).not.toContain('DROP TABLE');
  });
});
