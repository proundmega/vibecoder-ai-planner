-- Migration: 073_git_webhook_delivery_retention.sql
-- fg-66: index the global retention cutoff for git_webhook_deliveries.
-- Additive only; the job reads received_at, not payload data.

CREATE INDEX IF NOT EXISTS idx_git_webhook_deliveries_received_at
  ON git_webhook_deliveries (received_at);
