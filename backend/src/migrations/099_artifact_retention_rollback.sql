-- Rollback: 099_artifact_retention.sql
DROP INDEX IF EXISTS idx_harness_privacy_policies_artifact_retention;
ALTER TABLE harness_privacy_policies
  DROP COLUMN IF EXISTS artifact_retention_enabled;
