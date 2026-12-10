-- Migration: 079_ticket_requirement_trace.sql
-- fg-51: requirement -> code/test/verification evidence snapshots per PR head.
-- Additive only: existing tickets are grandfathered until a snapshot exists.

CREATE TABLE IF NOT EXISTS ticket_requirement_trace (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  requirement_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified', 'partial', 'missing', 'waived')),
  code_refs JSONB NOT NULL DEFAULT '[]',
  test_refs JSONB NOT NULL DEFAULT '[]',
  verification_refs JSONB NOT NULL DEFAULT '[]',
  evidence_sha TEXT NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  waiver_reason TEXT,
  waiver_expires_at TIMESTAMPTZ,
  waiver_by BIGINT REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_requirement_trace_head
  ON ticket_requirement_trace(ticket_id, requirement_id, evidence_sha);
CREATE INDEX IF NOT EXISTS idx_requirement_trace_ticket
  ON ticket_requirement_trace(ticket_id, computed_at DESC);

CREATE TABLE IF NOT EXISTS ticket_requirement_trace_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  action VARCHAR(32) NOT NULL,
  run_id TEXT,
  evidence_sha TEXT,
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
  actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  actor_agent_id BIGINT REFERENCES agents(id) ON DELETE SET NULL,
  detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_requirement_trace_events_ticket
  ON ticket_requirement_trace_events(ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requirement_trace_events_run
  ON ticket_requirement_trace_events(run_id);
