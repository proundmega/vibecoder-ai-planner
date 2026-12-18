-- Rollback: 091_project_intake_proposals_rollback.sql
-- Removes only the additive fg-154 intake proposal objects and ticket links.

DROP INDEX IF EXISTS idx_tickets_intake_proposal;
ALTER TABLE tickets
  DROP COLUMN IF EXISTS intake_item_index,
  DROP COLUMN IF EXISTS intake_proposal_id;

DROP TRIGGER IF EXISTS trg_project_intake_events_append_only
  ON project_intake_events;
DROP FUNCTION IF EXISTS project_intake_events_append_only();

DROP INDEX IF EXISTS idx_project_intake_events_project_created;
DROP INDEX IF EXISTS idx_project_intake_events_proposal_created;
DROP TABLE IF EXISTS project_intake_events;

DROP INDEX IF EXISTS idx_project_intake_proposals_project_status;
DROP INDEX IF EXISTS idx_project_intake_proposals_project_created;
DROP TABLE IF EXISTS project_intake_proposals;
