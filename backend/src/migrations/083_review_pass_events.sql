-- Migration: 083_review_pass_events.sql
-- fg-47: record why a second review pass ran or was skipped, and what the
-- aggregate decided. Attempt rows remain the authoritative review evidence;
-- these rows are the lightweight pass timeline consumed by operators and the
-- review UI.

CREATE TABLE IF NOT EXISTS ticket_review_pass_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  attempt_id UUID REFERENCES ticket_review_attempts(id) ON DELETE SET NULL,
  parent_attempt_id UUID REFERENCES ticket_review_attempts(id) ON DELETE SET NULL,
  reviewed_sha TEXT NOT NULL CHECK (reviewed_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  review_pass TEXT NOT NULL CHECK (review_pass IN ('primary', 'second')),
  event TEXT NOT NULL CHECK (event IN (
    'selected', 'skipped', 'started', 'completed', 'failed',
    'aggregated', 'escalated', 'finalized'
  )),
  reason TEXT,
  mode TEXT CHECK (mode IS NULL OR mode IN ('off', 'advisory', 'blocking')),
  trigger TEXT CHECK (trigger IS NULL OR trigger IN (
    'always', 'high_risk', 'disagreement', 'off'
  )),
  provider TEXT,
  model TEXT,
  independent BOOLEAN,
  prompt_version TEXT,
  detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_review_pass_events_ticket
  ON ticket_review_pass_events(ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_pass_events_attempt
  ON ticket_review_pass_events(attempt_id, created_at DESC);
