-- Rollback: 102_qa_signals_rollback.sql
-- Removes only the additive fg-170 bug-fix signal and QA retry/quarantine state.

DROP INDEX IF EXISTS idx_qa_quarantines_ticket;
DROP INDEX IF EXISTS idx_qa_quarantines_active;
DROP TABLE IF EXISTS qa_quarantines;

ALTER TABLE qa_verifications
  DROP COLUMN IF EXISTS last_failure_kind,
  DROP COLUMN IF EXISTS next_attempt_at,
  DROP COLUMN IF EXISTS failure_streak,
  DROP COLUMN IF EXISTS retry_count;

ALTER TABLE tickets
  DROP COLUMN IF EXISTS is_bug_fix;
