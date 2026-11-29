const fs = require('fs');
const path = require('path');

const MIGRATION = path.join(__dirname, '../migrations/068_git_webhooks.sql');
const ROLLBACK = path.join(__dirname, '../migrations/068_git_webhooks_rollback.sql');
const APPLY = path.join(__dirname, '../migrations/apply.js');

describe('fg-63 webhook migration (068)', () => {
  it('is registered after 067', () => {
    const sql = fs.readFileSync(APPLY, 'utf8');
    const previous = sql.indexOf('067_repo_profile_events.sql');
    const current = sql.indexOf('068_git_webhooks.sql');
    expect(previous).toBeGreaterThan(-1);
    expect(current).toBeGreaterThan(previous);
  });

  it('adds the repository secret columns and the delivery audit table', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS webhook_secret_encrypted');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS webhook_secret_created_at');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS git_webhook_deliveries');
    expect(sql).toContain('git_webhook_delivery_unique');
    expect(sql).toContain('UNIQUE (repo_id, delivery_id)');
    expect(sql).toContain('payload_sha256');
    expect(sql).toContain("outcome IN ('received', 'applied', 'ignored', 'failed')");
    expect(sql).toContain('review_number');
    expect(sql).toContain('event_at');
  });

  it('extends the notification type with git_review', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain('notifications_type_check');
    expect(sql).toContain("'git_review'");
  });

  it('rolls back the table and columns without restoring the old check', () => {
    const sql = fs.readFileSync(ROLLBACK, 'utf8');
    expect(sql).toContain('DROP TABLE IF EXISTS git_webhook_deliveries');
    expect(sql).toContain('DROP COLUMN IF EXISTS webhook_secret_created_at');
    expect(sql).toContain('DROP COLUMN IF EXISTS webhook_secret_encrypted');
    // Non-destructive: keep the extended check and any existing git_review
    // rows, otherwise restoring the old check would fail validation.
    const statements = sql
      .split('\n')
      .filter(line => !line.trim().startsWith('--'))
      .join('\n');
    expect(statements).not.toMatch(/notifications/i);
    expect(statements).not.toMatch(/git_review/);
  });
});
