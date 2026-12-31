-- Migration: 102_qa_signals.sql
-- fg-170: structured bug-fix signal and QA retry/quarantine state.

ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS is_bug_fix BOOLEAN;

ALTER TABLE qa_verifications
  ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  ADD COLUMN IF NOT EXISTS failure_streak INTEGER NOT NULL DEFAULT 0 CHECK (failure_streak >= 0),
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_failure_kind VARCHAR(32);

CREATE TABLE IF NOT EXISTS qa_quarantines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  head_sha VARCHAR(64) NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  reason VARCHAR(64) NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  released_at TIMESTAMPTZ,
  release_reason VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ticket_id, head_sha)
);

CREATE INDEX IF NOT EXISTS idx_qa_quarantines_active
  ON qa_quarantines (project_id, expires_at)
  WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_qa_quarantines_ticket
  ON qa_quarantines (ticket_id, expires_at)
  WHERE released_at IS NULL;
