const fs = require('fs');
const path = require('path');
const { SQL_FILES } = require('../migrations/apply');

const MIGRATION = path.join(__dirname, '../migrations/095_user_api_tokens.sql');
const ROLLBACK = path.join(__dirname, '../migrations/095_user_api_tokens_rollback.sql');

describe('AUTH-2 migration 095_user_api_tokens', () => {
  test('is registered after 094 with a rollback sibling', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('095_user_api_tokens.sql');
    expect(names.indexOf('095_user_api_tokens.sql'))
      .toBeGreaterThan(names.indexOf('094_autonomy_merge_quota_reservations.sql'));
    expect(fs.existsSync(ROLLBACK)).toBe(true);
  });

  test('stores only hashed tokens with scopes, expiry and ownership', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS user_api_tokens');
    expect(sql).toContain('user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE');
    expect(sql).toContain('token_prefix VARCHAR(16) NOT NULL');
    expect(sql).toContain('token_hash CHAR(64) NOT NULL UNIQUE');
    expect(sql).toContain('scopes <@ ARRAY[\'read\', \'write\']');
    expect(sql).toContain('expires_at TIMESTAMPTZ NOT NULL');
    expect(sql).toContain('revoked_at TIMESTAMPTZ');
    expect(sql).not.toContain('raw_token');
  });

  test('rotation migration 103 is registered after 098 with a rollback sibling (fg-176 FR2)', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    const rotation = path.join(__dirname, '../migrations/103_user_api_token_rotation.sql');
    const rollback = path.join(__dirname, '../migrations/103_user_api_token_rotation_rollback.sql');
    expect(names).toContain('103_user_api_token_rotation.sql');
    expect(names.indexOf('103_user_api_token_rotation.sql'))
      .toBeGreaterThan(names.indexOf('098_work_orchestration.sql'));
    expect(fs.existsSync(rotation)).toBe(true);
    expect(fs.existsSync(rollback)).toBe(true);

    const sql = fs.readFileSync(rotation, 'utf8');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS rotated_from_id BIGINT');
    expect(sql).toContain('REFERENCES user_api_tokens(id) ON DELETE SET NULL');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS idx_user_api_tokens_rotated_from');
    expect(sql).toContain('WHERE rotated_from_id IS NOT NULL');
    expect(sql).not.toContain('raw_token');

    const rollbackSql = fs.readFileSync(rollback, 'utf8');
    expect(rollbackSql).toContain('DROP INDEX IF EXISTS idx_user_api_tokens_rotated_from');
    expect(rollbackSql).toContain('DROP COLUMN IF EXISTS rotated_from_id');
    expect(rollbackSql).not.toContain('DROP TABLE');
  });

  test('rollback removes only the token table and indexes', () => {
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    expect(rollback).toContain('DROP TABLE IF EXISTS user_api_tokens');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_user_api_tokens_user_created');
    expect(rollback).toContain('DROP INDEX IF EXISTS idx_user_api_tokens_user_active');
    expect(rollback).not.toContain('DROP TABLE IF EXISTS users');
  });
});
