-- Rollback: 069_git_webhooks.sql
-- Non-destructive: keep the extended notifications check and existing
-- git_review rows so a code rollback does not fail validation.

DROP TABLE IF EXISTS git_webhook_deliveries;

ALTER TABLE project_repos
  DROP COLUMN IF EXISTS webhook_secret_created_at,
  DROP COLUMN IF EXISTS webhook_secret_encrypted;
