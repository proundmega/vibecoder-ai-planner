-- Rollback: 081_ticket_trace_events_no_ticket_fk.sql
-- Reintroduces the parent FK. This fails if orphaned events exist (for example
-- events for a hard-deleted ticket); clean those up before rolling back.
ALTER TABLE ticket_requirement_trace_events
  ADD CONSTRAINT ticket_requirement_trace_events_ticket_id_fkey
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE;
