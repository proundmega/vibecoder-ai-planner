-- Rollback: 084_autonomy_policy.sql
DROP INDEX IF EXISTS idx_autonomy_policy_changes_scope;
DROP TABLE IF EXISTS autonomy_policy_changes;
DROP INDEX IF EXISTS idx_autonomy_decisions_ticket;
DROP TABLE IF EXISTS autonomy_decisions;
DROP TABLE IF EXISTS autonomy_global_control;
DROP TABLE IF EXISTS project_autonomy_policies;
DROP INDEX IF EXISTS idx_ticket_assessments_revision;
DROP INDEX IF EXISTS idx_ticket_assessments_ticket;
DROP TABLE IF EXISTS ticket_assessments;
DROP INDEX IF EXISTS uq_ticket_spec_reviews_revision_round;
DROP INDEX IF EXISTS idx_ticket_spec_reviews_revision;
DROP INDEX IF EXISTS idx_ticket_spec_reviews_ticket;
DROP TABLE IF EXISTS ticket_spec_reviews;
