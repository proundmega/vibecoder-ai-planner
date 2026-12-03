-- Rollback: 075_git_webhook_rotation_grace_rollback.sql
-- Drops the previous-secret grace columns; the current secret is untouched.

ALTER TABLE project_repos
  DROP COLUMN IF EXISTS webhook_previous_secret_expires_at,
  DROP COLUMN IF EXISTS webhook_previous_secret_encrypted;
