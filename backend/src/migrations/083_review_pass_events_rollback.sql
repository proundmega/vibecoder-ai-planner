-- Rollback: 083_review_pass_events.sql
DROP INDEX IF EXISTS idx_review_pass_events_attempt;
DROP INDEX IF EXISTS idx_review_pass_events_ticket;
DROP TABLE IF EXISTS ticket_review_pass_events;
