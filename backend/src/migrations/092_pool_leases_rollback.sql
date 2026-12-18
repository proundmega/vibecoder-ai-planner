-- Rollback: 092_pool_leases_rollback.sql
-- Removes only the additive fg-155 pool lease objects. Existing tickets,
-- projects, agent runtimes and harness tables are untouched.

DROP TRIGGER IF EXISTS trg_pool_lease_events_append_only
  ON pool_lease_events;
DROP FUNCTION IF EXISTS pool_lease_events_append_only();

DROP INDEX IF EXISTS idx_pool_lease_events_project_created;
DROP INDEX IF EXISTS idx_pool_lease_events_lease_created;
DROP TABLE IF EXISTS pool_lease_events;

DROP INDEX IF EXISTS idx_pool_leases_cleanup_attempts;
DROP INDEX IF EXISTS idx_pool_leases_active_expiry;
DROP INDEX IF EXISTS idx_pool_leases_project_state;
DROP INDEX IF EXISTS idx_pool_leases_state_created;
DROP INDEX IF EXISTS uq_pool_leases_token_hash;
DROP INDEX IF EXISTS uq_pool_leases_active_ticket;
DROP TABLE IF EXISTS pool_leases;
