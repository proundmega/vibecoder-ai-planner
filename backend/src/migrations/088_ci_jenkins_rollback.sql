-- Rollback: 088_ci_jenkins.sql
DROP INDEX IF EXISTS ci_webhook_deliveries_project_received;
DROP TABLE IF EXISTS ci_webhook_deliveries;
DROP INDEX IF EXISTS ci_audit_events_build_created;
DROP INDEX IF EXISTS ci_audit_events_ticket_created;
DROP INDEX IF EXISTS ci_audit_events_project_created;
DROP TABLE IF EXISTS ci_audit_events;
DROP INDEX IF EXISTS ci_builds_reconcile;
DROP INDEX IF EXISTS ci_builds_ticket_created;
DROP INDEX IF EXISTS ci_builds_one_active_head;
DROP TABLE IF EXISTS ci_builds;
DROP TABLE IF EXISTS project_ci_configs;
