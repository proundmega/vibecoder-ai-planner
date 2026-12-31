-- Rollback: 108_planning_coauthoring_rollback.sql
-- Removes only the additive fg-182 planning co-authoring objects.

DROP INDEX IF EXISTS idx_ticket_planning_drafts_ticket_file;
DROP INDEX IF EXISTS idx_ticket_planning_drafts_project_created;
DROP INDEX IF EXISTS idx_ticket_planning_drafts_ticket_created;
DROP TABLE IF EXISTS ticket_planning_drafts;

DROP TRIGGER IF EXISTS trg_project_intake_refinement_events_append_only
  ON project_intake_refinement_events;
DROP FUNCTION IF EXISTS project_intake_refinement_events_append_only();

DROP INDEX IF EXISTS idx_project_intake_refinement_events_project_created;
DROP INDEX IF EXISTS idx_project_intake_refinement_events_proposal_created;
DROP TABLE IF EXISTS project_intake_refinement_events;

DROP INDEX IF EXISTS idx_project_intake_refinements_project_created;
DROP INDEX IF EXISTS idx_project_intake_refinements_proposal_turn;
DROP TABLE IF EXISTS project_intake_refinements;
