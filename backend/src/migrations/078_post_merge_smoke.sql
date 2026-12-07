-- Migration: 078_post_merge_smoke.sql
-- fg-115 (fg-36 D13b): opt-in post-merge smoke command and its agent queue.
-- Additive only: existing projects keep smoke verification off.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS post_merge_smoke_command TEXT,
  ADD COLUMN IF NOT EXISTS post_merge_smoke_timeout_seconds INT NOT NULL DEFAULT 600;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'projects_post_merge_smoke_command_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_post_merge_smoke_command_check
      CHECK (
        post_merge_smoke_command IS NULL
        OR length(btrim(post_merge_smoke_command)) BETWEEN 1 AND 500
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'projects_post_merge_smoke_timeout_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_post_merge_smoke_timeout_check
      CHECK (post_merge_smoke_timeout_seconds BETWEEN 30 AND 86400);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS merge_smoke_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_id UUID NOT NULL UNIQUE REFERENCES merge_verifications(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  merge_commit_sha TEXT NOT NULL,
  base_branch TEXT,
  command TEXT NOT NULL,
  timeout_seconds INT NOT NULL DEFAULT 600
    CHECK (timeout_seconds BETWEEN 30 AND 86400),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'passed', 'failed', 'timed_out')),
  runtime_id TEXT,
  lease_until TIMESTAMPTZ,
  exit_code INT,
  output TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS merge_smoke_jobs_due_idx
  ON merge_smoke_jobs (project_id, created_at)
  WHERE status IN ('queued', 'claimed');
