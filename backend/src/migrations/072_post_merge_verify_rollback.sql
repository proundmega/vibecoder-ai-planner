-- Rollback: 072_post_merge_verify.sql
-- The incident/verification tables are additive and only hold post-merge
-- evidence; dropping them loses no merge or ticket state.
-- The extended notification check is kept (as 069 does), because existing
-- merge_verification_failed rows would fail the old constraint.

DROP INDEX IF EXISTS idx_merge_queue_merged_recent;
DROP TABLE IF EXISTS merge_incidents;
DROP TABLE IF EXISTS merge_verifications;

ALTER TABLE projects
  DROP CONSTRAINT IF EXISTS projects_post_merge_verify_timeout_check,
  DROP CONSTRAINT IF EXISTS projects_post_merge_verify_checks_check,
  DROP COLUMN IF EXISTS post_merge_verify,
  DROP COLUMN IF EXISTS post_merge_verify_timeout_seconds,
  DROP COLUMN IF EXISTS post_merge_verify_required_checks;
