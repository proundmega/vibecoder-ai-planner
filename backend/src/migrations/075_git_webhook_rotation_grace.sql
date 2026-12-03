-- Migration: 075_git_webhook_rotation_grace.sql
-- fg-71: retain the previous webhook secret for a bounded rotation grace.
-- Additive only; the receiver falls back to the previous secret until it
-- expires, then overwrites it on the next rotation.

ALTER TABLE project_repos
  ADD COLUMN IF NOT EXISTS webhook_previous_secret_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS webhook_previous_secret_expires_at TIMESTAMPTZ;
