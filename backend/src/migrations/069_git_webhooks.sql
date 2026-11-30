-- Migration: 069_git_webhooks.sql
-- fg-63 phase A: per-repository webhook secrets and delivery audit.
-- Additive only. The receiver is shipped in phase B.

ALTER TABLE project_repos
  ADD COLUMN IF NOT EXISTS webhook_secret_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS webhook_secret_created_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS git_webhook_deliveries (
  id BIGSERIAL PRIMARY KEY,
  repo_id BIGINT NOT NULL REFERENCES project_repos(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider VARCHAR(20) NOT NULL,
  delivery_id TEXT NOT NULL,
  event TEXT NOT NULL,
  action TEXT,
  outcome TEXT NOT NULL DEFAULT 'received'
    CHECK (outcome IN ('received', 'applied', 'ignored', 'failed')),
  ticket_id BIGINT REFERENCES tickets(id) ON DELETE SET NULL,
  review_number INTEGER,
  event_at TIMESTAMPTZ,
  payload_sha256 CHAR(64) NOT NULL,
  error_code TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  CONSTRAINT git_webhook_delivery_unique UNIQUE (repo_id, delivery_id)
);

CREATE INDEX IF NOT EXISTS idx_git_webhook_deliveries_project
  ON git_webhook_deliveries (project_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_git_webhook_deliveries_ticket
  ON git_webhook_deliveries (ticket_id, event_at DESC);

-- The rollback keeps this extended check and any existing git_review rows;
-- restoring the old check would fail validation on those rows.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('question', 'run_succeeded', 'run_failed', 'budget_exceeded', 'git_review'));
