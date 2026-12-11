-- Migration: 082_review_pass.sql
-- fg-47: a second review pass for the same reviewed SHA. Reuse the fg-31
-- attempts/findings tables; add the pass discriminator and link the second
-- attempt to the primary one. The completed-attempt unique index must include
-- the pass or the second attempt collides with the primary.

ALTER TABLE ticket_review_attempts
  ADD COLUMN IF NOT EXISTS review_pass TEXT NOT NULL DEFAULT 'primary'
    CHECK (review_pass IN ('primary', 'second')),
  ADD COLUMN IF NOT EXISTS parent_attempt_id UUID
    REFERENCES ticket_review_attempts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS trigger_reason TEXT,
  ADD COLUMN IF NOT EXISTS prompt_version TEXT;

ALTER TABLE ticket_review_attempts
  DROP CONSTRAINT IF EXISTS ticket_review_attempts_second_parent_check;
ALTER TABLE ticket_review_attempts
  ADD CONSTRAINT ticket_review_attempts_second_parent_check
  CHECK (review_pass = 'primary' OR parent_attempt_id IS NOT NULL);

DROP INDEX IF EXISTS uq_review_attempt_completed;
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_attempt_completed
  ON ticket_review_attempts (ticket_id, reviewed_sha, review_pass)
  WHERE status = 'completed';

CREATE INDEX IF NOT EXISTS idx_review_attempts_pass
  ON ticket_review_attempts (ticket_id, reviewed_sha, review_pass, created_at DESC);
