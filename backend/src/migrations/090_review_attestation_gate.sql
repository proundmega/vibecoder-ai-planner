-- Migration: 090_review_attestation_gate.sql
-- fg-151: provider-neutral exact-SHA review attestation policy and reviewer
-- session/model identity on review attempts. Additive only.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS review_gate_mode TEXT NOT NULL DEFAULT 'enforce',
  ADD COLUMN IF NOT EXISTS review_require_distinct_session BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS review_require_distinct_model BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS review_require_agent_reviewer BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'projects_review_gate_mode_check'
       AND conrelid = 'projects'::regclass
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_review_gate_mode_check
      CHECK (review_gate_mode IN ('off', 'warn', 'enforce'));
  END IF;
END $$;

ALTER TABLE ticket_review_attempts
  ADD COLUMN IF NOT EXISTS reviewer_runtime_id BIGINT
    REFERENCES agent_runtimes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewer_session_id TEXT,
  ADD COLUMN IF NOT EXISTS reviewer_kind TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ticket_review_attempts_reviewer_kind_check'
       AND conrelid = 'ticket_review_attempts'::regclass
  ) THEN
    ALTER TABLE ticket_review_attempts
      ADD CONSTRAINT ticket_review_attempts_reviewer_kind_check
      CHECK (reviewer_kind IS NULL OR reviewer_kind IN ('agent', 'human'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_review_attempts_reviewer_runtime
  ON ticket_review_attempts(reviewer_runtime_id)
  WHERE reviewer_runtime_id IS NOT NULL;

ALTER TABLE merge_queue
  ADD COLUMN IF NOT EXISTS external_merge BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS external_merge BOOLEAN NOT NULL DEFAULT FALSE;
