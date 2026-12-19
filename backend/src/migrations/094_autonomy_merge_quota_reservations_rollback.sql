-- Rollback: 094_autonomy_merge_quota_reservations_rollback.sql
-- Removes only the additive fg-139 D3 quota reservation objects.

DROP INDEX IF EXISTS idx_autonomy_merge_quota_queue;
DROP INDEX IF EXISTS idx_autonomy_merge_quota_project_reserved;
DROP TABLE IF EXISTS autonomy_merge_quota_reservations;
