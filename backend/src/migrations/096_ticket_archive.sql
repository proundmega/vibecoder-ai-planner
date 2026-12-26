-- Migration: 096_ticket_archive.sql
-- UX-3: archive completed tickets instead of deleting them. Archived tickets
-- remain recoverable and are hidden from the default project board and agent
-- backlog queries.

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tickets_project_archived
  ON tickets(project_id, archived_at)
  WHERE deleted_at IS NULL;
