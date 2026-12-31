-- Rollback: 101_repo_profile_event_audit.sql
-- Restores the 067 best-effort event table shape (no trigger/audit bounds)
-- and its original foreign keys. The restored FKs are NOT VALID so rollback
-- succeeds even if parents were deleted while the append-only table held
-- historical rows; new rows are still checked and future cascades apply.

DROP TRIGGER IF EXISTS trg_repo_profile_events_append_only
  ON repo_profile_events;
DROP FUNCTION IF EXISTS repo_profile_events_append_only();

DROP INDEX IF EXISTS idx_repo_profile_events_created_at;

ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_metadata_check;
ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_status_check;
ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_version_check;
ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_actor_check;
ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_project_scope_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'repo_profile_events_project_id_fkey'
      AND conrelid = 'repo_profile_events'::regclass
  ) THEN
    ALTER TABLE repo_profile_events
      ADD CONSTRAINT repo_profile_events_project_id_fkey
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'repo_profile_events_profile_id_fkey'
      AND conrelid = 'repo_profile_events'::regclass
  ) THEN
    ALTER TABLE repo_profile_events
      ADD CONSTRAINT repo_profile_events_profile_id_fkey
      FOREIGN KEY (profile_id) REFERENCES repo_profiles(id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'repo_profile_events_actor_id_fkey'
      AND conrelid = 'repo_profile_events'::regclass
  ) THEN
    ALTER TABLE repo_profile_events
      ADD CONSTRAINT repo_profile_events_actor_id_fkey
      FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
  END IF;
END;
$$;
