-- Rollback: 096_ticket_archive_rollback.sql
-- Removes only the UX-3 archive column and index.

DROP INDEX IF EXISTS idx_tickets_project_archived;
ALTER TABLE tickets DROP COLUMN IF EXISTS archived_at;
