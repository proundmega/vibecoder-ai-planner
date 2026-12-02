-- Rollback: 073_git_webhook_delivery_retention_rollback.sql
-- Drops the retention cutoff index; delivery rows are not touched.

DROP INDEX IF EXISTS idx_git_webhook_deliveries_received_at;
