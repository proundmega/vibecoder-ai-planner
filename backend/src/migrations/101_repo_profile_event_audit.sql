-- Migration: 101_repo_profile_event_audit.sql
-- fg-169 (fg-39 D18): audit-grade repo profile events.
--
-- The 067 event table was a best-effort operational log. This migration makes
-- the rows immutable audit records:
--   * drop cascading/set-null foreign keys so parent deletions can never
--     rewrite or cascade into immutable events (matching harness_events and
--     pool_lease_events),
--   * bound project/actor/version/status/metadata columns,
--   * reject UPDATE and non-retention DELETE with a trigger, and
--   * index the retention cutoff.

ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_project_id_fkey;
ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_profile_id_fkey;
ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_actor_id_fkey;

ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_project_scope_check;
ALTER TABLE repo_profile_events
  ADD CONSTRAINT repo_profile_events_project_scope_check
  CHECK (project_id > 0);

ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_actor_check;
ALTER TABLE repo_profile_events
  ADD CONSTRAINT repo_profile_events_actor_check
  CHECK (actor_id IS NULL OR actor_id > 0);

ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_version_check;
ALTER TABLE repo_profile_events
  ADD CONSTRAINT repo_profile_events_version_check
  CHECK (version IS NULL OR (version > 0 AND version <= 1000000));

ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_status_check;
ALTER TABLE repo_profile_events
  ADD CONSTRAINT repo_profile_events_status_check
  CHECK (
    (from_status IS NULL OR from_status IN ('draft', 'active', 'inactive'))
    AND (to_status IS NULL OR to_status IN ('draft', 'active', 'inactive'))
  );

ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_metadata_check;
ALTER TABLE repo_profile_events
  ADD CONSTRAINT repo_profile_events_metadata_check
  CHECK (
    jsonb_typeof(metadata) = 'object'
    AND octet_length(metadata::text) <= 16384
  );

CREATE INDEX IF NOT EXISTS idx_repo_profile_events_created_at
  ON repo_profile_events(created_at, id);

CREATE OR REPLACE FUNCTION repo_profile_events_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'repo_profile_events is append-only';
  END IF;
  IF TG_OP = 'DELETE'
     AND current_setting('repo_profile.allow_event_purge', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'repo_profile_events rows may only be removed by retention';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_repo_profile_events_append_only
  ON repo_profile_events;
CREATE TRIGGER trg_repo_profile_events_append_only
  BEFORE UPDATE OR DELETE ON repo_profile_events
  FOR EACH ROW EXECUTE FUNCTION repo_profile_events_append_only();

COMMENT ON TABLE repo_profile_events IS
  'Append-only repo profile audit events (fg-39 D10, fg-169). Retention deletes are gated by repo_profile.allow_event_purge.';
