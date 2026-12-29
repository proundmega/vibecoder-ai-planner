-- Migration: 097_qa_verifications.sql
-- fg-159: behavioral QA verification jobs, one row per ticket/head SHA.

CREATE TABLE IF NOT EXISTS qa_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  pr_url TEXT,
  base_ref TEXT,
  head_ref TEXT,
  head_sha VARCHAR(64) NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  profile_id UUID,
  status VARCHAR(16) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'completed', 'failed', 'cancelled')),
  verdict VARCHAR(16)
    CHECK (verdict IS NULL OR verdict IN ('pass', 'fail', 'partial', 'error')),
  summary TEXT,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  claimed_by_runtime BIGINT REFERENCES agent_runtimes(id) ON DELETE SET NULL,
  lease_expires_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE (ticket_id, head_sha)
);

CREATE INDEX IF NOT EXISTS idx_qa_verifications_queue
  ON qa_verifications (status, created_at);
CREATE INDEX IF NOT EXISTS idx_qa_verifications_ticket_latest
  ON qa_verifications (ticket_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_qa_verifications_claimed_runtime
  ON qa_verifications (claimed_by_runtime)
  WHERE claimed_by_runtime IS NOT NULL;
