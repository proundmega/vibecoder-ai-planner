-- Rollback: 076_merge_queue_retry_rollback.sql
-- Drops the retry bookkeeping; existing queue rows keep their status and history.

DROP INDEX IF EXISTS idx_merge_queue_due;

ALTER TABLE merge_queue
  DROP COLUMN IF EXISTS next_attempt_at,
  DROP COLUMN IF EXISTS attempts;
