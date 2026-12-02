-- Migration: 073_merge_revert.sql
-- fg-36d2: revert a merge through a provider revert PR/MR, record the rollback
-- on the incident and notify the project audience.

ALTER TABLE merge_incidents
  ADD COLUMN IF NOT EXISTS rollback_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rolled_back_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rollback_commit_sha TEXT,
  ADD COLUMN IF NOT EXISTS rollback_error TEXT;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'question', 'run_succeeded', 'run_failed', 'budget_exceeded',
    'git_review', 'merge_verification_failed', 'merge_rollback_requested'
  ));
