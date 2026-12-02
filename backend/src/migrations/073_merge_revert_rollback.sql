-- Rollback: 073_merge_revert.sql
-- The incident rollback columns are additive and only hold post-merge
-- evidence. The extended notification check is kept, as in 069/072, because
-- existing merge_rollback_requested rows would fail the old constraint.

ALTER TABLE merge_incidents
  DROP COLUMN IF EXISTS rollback_requested_at,
  DROP COLUMN IF EXISTS rolled_back_at,
  DROP COLUMN IF EXISTS rollback_commit_sha,
  DROP COLUMN IF EXISTS rollback_error;
