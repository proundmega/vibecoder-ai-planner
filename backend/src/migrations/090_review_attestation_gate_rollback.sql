-- Rollback: 090_review_attestation_gate.sql
ALTER TABLE tickets
  DROP COLUMN IF EXISTS external_merge;

ALTER TABLE merge_queue
  DROP COLUMN IF EXISTS external_merge;

DROP INDEX IF EXISTS idx_review_attempts_reviewer_runtime;

ALTER TABLE ticket_review_attempts
  DROP CONSTRAINT IF EXISTS ticket_review_attempts_reviewer_kind_check,
  DROP COLUMN IF EXISTS reviewer_kind,
  DROP COLUMN IF EXISTS reviewer_session_id,
  DROP COLUMN IF EXISTS reviewer_runtime_id;

ALTER TABLE projects
  DROP CONSTRAINT IF EXISTS projects_review_gate_mode_check,
  DROP COLUMN IF EXISTS review_require_agent_reviewer,
  DROP COLUMN IF EXISTS review_require_distinct_model,
  DROP COLUMN IF EXISTS review_require_distinct_session,
  DROP COLUMN IF EXISTS review_gate_mode;
