const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/107_portfolio_attention_state.sql');
const ROLLBACK = path.join(
  __dirname, '../migrations/107_portfolio_attention_state_rollback.sql');

describe('fg-181 NFR3 migration 107_portfolio_attention_state', () => {
  test('is registered after 098 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('107_portfolio_attention_state.sql');
    expect(names.indexOf('107_portfolio_attention_state.sql'))
      .toBeGreaterThan(names.indexOf('098_work_orchestration.sql'));
    expect(names.filter((name) => name === '107_portfolio_attention_state.sql'))
      .toHaveLength(1);
    expect(fs.existsSync(MIGRATION)).toBe(true);
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('creates bounded per-user state and saved view tables with FKs and indexes', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS portfolio_attention_states');
    expect(sql).toContain('user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE');
    expect(sql).toContain('attention_id VARCHAR(200) NOT NULL');
    expect(sql).toContain('project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE');
    expect(sql).toContain("CHECK (state IN ('unread', 'read', 'dismissed'))");
    expect(sql).toContain('PRIMARY KEY (user_id, attention_id)');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_portfolio_attention_states_user_project_state');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS portfolio_saved_views');
    expect(sql).toContain('name VARCHAR(60) NOT NULL');
    expect(sql).toContain('filters JSONB NOT NULL');
    expect(sql).toContain('UNIQUE (user_id, name)');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_portfolio_saved_views_user_updated');
  });

  test('rollback drops only the new presentation tables and indexes', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TABLE IF EXISTS portfolio_saved_views');
    expect(rollback).toContain('DROP TABLE IF EXISTS portfolio_attention_states');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_portfolio_attention_states_user_project_state');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_portfolio_saved_views_user_updated');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS tickets');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS projects');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS users');
  });
});
