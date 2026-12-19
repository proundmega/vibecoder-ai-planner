-- Migration: 092_pool_leases.sql
-- fg-155: ephemeral multi-project worker pool leases and append-only audit
-- events. Additive only; fixed node/runtime tables remain untouched.

CREATE TABLE IF NOT EXISTS pool_leases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  role VARCHAR(20) NOT NULL DEFAULT 'worker'
    CHECK (role IN ('worker', 'reviewer', 'planner')),
  state VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (state IN (
      'queued', 'spawning', 'running', 'cleanup',
      'succeeded', 'failed', 'cancelled', 'expired'
    )),
  model_id BIGINT REFERENCES provider_models(id) ON DELETE SET NULL,
  provider VARCHAR(64),
  model VARCHAR(200),
  runtime_id BIGINT REFERENCES agent_runtimes(id) ON DELETE SET NULL,
  container_id VARCHAR(128),
  workspace_key VARCHAR(200),
  token_hash CHAR(64),
  token_expires_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  error_code VARCHAR(64),
  cleanup_attempts INTEGER NOT NULL DEFAULT 0 CHECK (cleanup_attempts >= 0),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object')
);

-- At most one active lease per ticket prevents concurrent scheduler ticks or
-- duplicate spawns from claiming the same work.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_ticket
  ON pool_leases(ticket_id)
  WHERE state IN ('queued', 'spawning', 'running');

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_token_hash
  ON pool_leases(token_hash)
  WHERE token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pool_leases_state_created
  ON pool_leases(state, created_at);
CREATE INDEX IF NOT EXISTS idx_pool_leases_project_state
  ON pool_leases(project_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pool_leases_active_expiry
  ON pool_leases(lease_expires_at)
  WHERE state IN ('spawning', 'running');
CREATE INDEX IF NOT EXISTS idx_pool_leases_cleanup_attempts
  ON pool_leases(cleanup_attempts, state)
  WHERE state = 'cleanup';

-- Like harness_events, the append-only audit table intentionally has no FKs:
-- deleting a project/ticket/lease must not cascade into an immutable event row
-- or fail because a SET NULL/CASCADE update hits the append-only trigger.
CREATE TABLE IF NOT EXISTS pool_lease_events (
  id BIGSERIAL PRIMARY KEY,
  lease_id UUID,
  project_id BIGINT,
  ticket_id BIGINT,
  event_type VARCHAR(50) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_lease_events_lease_created
  ON pool_lease_events(lease_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pool_lease_events_project_created
  ON pool_lease_events(project_id, created_at DESC);

CREATE OR REPLACE FUNCTION pool_lease_events_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE'
     AND current_setting('pool.allow_event_purge', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '% rows may only be removed by retention', TG_TABLE_NAME;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pool_lease_events_append_only
  ON pool_lease_events;
CREATE TRIGGER trg_pool_lease_events_append_only
  BEFORE UPDATE OR DELETE ON pool_lease_events
  FOR EACH ROW EXECUTE FUNCTION pool_lease_events_append_only();
