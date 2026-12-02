-- Rollback: 071_git_webhook_ticket_lookup.sql
-- Non-destructive: dropping the lookup index does not touch ticket rows.

DROP INDEX IF EXISTS idx_tickets_project_pr_url_key;
