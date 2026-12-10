-- Migration: 081_ticket_trace_events_no_ticket_fk.sql
-- fg-51: a gate_blocked event is written while the caller still holds
-- `SELECT ... FOR UPDATE` on the ticket row (PhaseService/FixEscalationService).
-- The ticket_id FK needs a KEY SHARE lock on that parent row, so the insert
-- would wait behind the caller's own lock and hang the transition.
--
-- Events are an append-only audit log; tickets are soft-deleted, and 079
-- already keeps ticket_id plus its indexes. Keep the column and drop only the
-- FK so the audit insert never needs the parent lock.

ALTER TABLE ticket_requirement_trace_events
  DROP CONSTRAINT IF EXISTS ticket_requirement_trace_events_ticket_id_fkey;
