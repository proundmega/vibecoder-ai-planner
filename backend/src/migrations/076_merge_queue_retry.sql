-- Migration: 076_merge_queue_retry.sql
-- fg-82 (fg-73 D1): bounded retry/backoff for retryable merge failures.
-- Additive only; existing rows start at attempts = 0 and are immediately due.

ALTER TABLE merge_queue
  ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_merge_queue_due
  ON merge_queue (next_attempt_at)
  WHERE status = 'queued';

COMMENT ON COLUMN merge_queue.attempts IS
  'Claims consumed by this entry; a retryable failure requeues until MERGE_QUEUE_MAX_ATTEMPTS';
COMMENT ON COLUMN merge_queue.next_attempt_at IS
  'Earliest time a requeued entry may be claimed; NULL is immediately due';
