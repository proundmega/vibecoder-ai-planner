-- Migration: 071_git_webhook_ticket_lookup.sql
-- fg-63 B2b: index the normalized ticket PR URL used by the webhook binding.
-- The expression must stay in sync with GitWebhookService.PR_URL_KEY_SQL.

CREATE INDEX IF NOT EXISTS idx_tickets_project_pr_url_key
  ON tickets (
    project_id,
    lower(rtrim(btrim(split_part(split_part(pr_url, '?', 1), '#', 1)), '/'))
  )
  WHERE pr_url IS NOT NULL AND deleted_at IS NULL;
