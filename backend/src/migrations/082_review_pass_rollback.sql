-- Rollback: 082_review_pass.sql
-- Restore the original completed-attempt uniqueness. This fails if more than
-- one pass has a completed attempt for the same (ticket, reviewed_sha); delete
-- the second-pass rows first or keep the 082 index when rolling forward again.
DROP INDEX IF EXISTS idx_review_attempts_pass;
DROP INDEX IF EXISTS uq_review_attempt_completed;
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_attempt_completed
  ON ticket_review_attempts (ticket_id, reviewed_sha)
  WHERE status = 'completed';

ALTER TABLE ticket_review_attempts
  DROP CONSTRAINT IF EXISTS ticket_review_attempts_second_parent_check;
ALTER TABLE ticket_review_attempts
  DROP COLUMN IF EXISTS prompt_version,
  DROP COLUMN IF EXISTS trigger_reason,
  DROP COLUMN IF EXISTS parent_attempt_id,
  DROP COLUMN IF EXISTS review_pass;
