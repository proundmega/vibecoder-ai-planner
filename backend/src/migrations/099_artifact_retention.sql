-- Migration: 099_artifact_retention.sql
-- fg-167 (fg-42 D8): opt-in per-project artifact retention.
-- The retention window already lives in harness_privacy_policies.artifact_retention_days;
-- enabling cleanup is a separate explicit switch so upgrading never starts deleting
-- existing artifacts until a project admin opts in.

ALTER TABLE harness_privacy_policies
  ADD COLUMN IF NOT EXISTS artifact_retention_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_harness_privacy_policies_artifact_retention
  ON harness_privacy_policies(project_id)
  WHERE artifact_retention_enabled;

COMMENT ON COLUMN harness_privacy_policies.artifact_retention_enabled IS
  'When true, the bounded artifact retention worker may clean expired project artifacts (fg-167).';
