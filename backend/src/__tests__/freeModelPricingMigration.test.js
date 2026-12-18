const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/089_free_model_pricing.sql');
const ROLLBACK = path.join(__dirname, '../migrations/089_free_model_pricing_rollback.sql');

describe('fg-143 migration 089_free_model_pricing', () => {
  test('FR1/NFR1 migration is registered after 088 with a rollback sibling', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('089_free_model_pricing.sql');
    expect(names.indexOf('089_free_model_pricing.sql'))
      .toBeGreaterThan(names.indexOf('088_ci_jenkins.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('FR1 inserts a zero-price subq-savant-1.4-free row idempotently', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain("'subq-savant-1.4-free'");
    expect(sql).toMatch(/VALUES\s*\n?\s*\('subq-savant-1\.4-free',\s*0,\s*0,\s*0,\s*TIMESTAMPTZ '2026-12-17T00:00:00Z'\)/);
    expect(sql).toContain('ON CONFLICT (model, effective_from) DO NOTHING');
    expect(sql).not.toContain("'beam-free'");
  });

  test('NFR1 rollback deletes only the new model/effective-date row', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DELETE FROM model_prices');
    expect(rollback).toContain("model = 'subq-savant-1.4-free'");
    expect(rollback).toContain("effective_from = TIMESTAMPTZ '2026-12-17T00:00:00Z'");
    expect(rollback).not.toContain('DELETE FROM model_prices;');
    expect(rollback).not.toContain("'beam-free'");
    expect(rollback).not.toContain('DROP TABLE');
  });
});
