-- Rollback: 093_autonomy_samples_cohorts_rollback.sql
-- Removes only additive fg-156 autonomy template/cohort/pause/sample/audit
-- objects; fg-52/fg-139 tables and defaults remain intact.

DROP TRIGGER IF EXISTS trg_autonomy_audit_events_append_only ON autonomy_audit_events;
DROP FUNCTION IF EXISTS autonomy_audit_events_append_only();

DROP INDEX IF EXISTS idx_autonomy_audit_events_type_created;
DROP INDEX IF EXISTS idx_autonomy_audit_events_project_created;
DROP TABLE IF EXISTS autonomy_audit_events;

DROP TRIGGER IF EXISTS trg_autonomy_sample_reviews_guard ON autonomy_sample_reviews;
DROP FUNCTION IF EXISTS autonomy_sample_reviews_guard();

DROP INDEX IF EXISTS idx_autonomy_sample_reviews_pending_expiry;
DROP INDEX IF EXISTS idx_autonomy_sample_reviews_ticket;
DROP INDEX IF EXISTS idx_autonomy_sample_reviews_project_status;
DROP TABLE IF EXISTS autonomy_sample_reviews;

DROP INDEX IF EXISTS idx_autonomy_rollout_pauses_active;
DROP INDEX IF EXISTS uq_autonomy_pause_active_cohort;
DROP INDEX IF EXISTS uq_autonomy_pause_active_project;
DROP INDEX IF EXISTS uq_autonomy_pause_active_global;
DROP TABLE IF EXISTS autonomy_rollout_pauses;

DROP INDEX IF EXISTS idx_autonomy_rollout_cohort_projects_project;
DROP TABLE IF EXISTS autonomy_rollout_cohort_projects;

DROP INDEX IF EXISTS idx_autonomy_rollout_cohorts_active;
DROP TABLE IF EXISTS autonomy_rollout_cohorts;

ALTER TABLE autonomy_decisions
  DROP CONSTRAINT IF EXISTS autonomy_decisions_evidence_snapshot_check,
  DROP CONSTRAINT IF EXISTS autonomy_decisions_risk_tier_check,
  DROP COLUMN IF EXISTS evidence_snapshot,
  DROP COLUMN IF EXISTS risk_tier,
  DROP COLUMN IF EXISTS policy_template;

ALTER TABLE project_autonomy_policies
  DROP CONSTRAINT IF EXISTS project_autonomy_policies_sample_rate_check,
  DROP CONSTRAINT IF EXISTS project_autonomy_policies_template_check,
  DROP COLUMN IF EXISTS sample_rate,
  DROP COLUMN IF EXISTS template_enabled,
  DROP COLUMN IF EXISTS policy_template;
