-- Migration: 072_post_merge_verify.sql
-- fg-36d1: post-merge verification policy, verification attempts and incidents.
-- Additive only: existing projects keep verification off.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS post_merge_verify BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS post_merge_verify_timeout_seconds INT NOT NULL DEFAULT 900,
  ADD COLUMN IF NOT EXISTS post_merge_verify_required_checks JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_post_merge_verify_timeout_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_post_merge_verify_timeout_check
      CHECK (post_merge_verify_timeout_seconds BETWEEN 30 AND 86400);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_post_merge_verify_checks_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_post_merge_verify_checks_check
      CHECK (jsonb_typeof(post_merge_verify_required_checks) = 'array');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS merge_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merge_queue_id UUID NOT NULL UNIQUE REFERENCES merge_queue(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  merge_commit_sha TEXT NOT NULL,
  base_branch TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'passed', 'failed', 'timeout', 'skipped')),
  required_checks JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(required_checks) = 'array'),
  checks JSONB,
  attempts INT NOT NULL DEFAULT 0,
  error_code TEXT,
  error TEXT,
  deadline_at TIMESTAMPTZ NOT NULL,
  next_check_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_merge_verifications_due
  ON merge_verifications (status, next_check_at) WHERE status = 'pending';
-- The sweep also recovers a merged queue row that has no verification row.
CREATE INDEX IF NOT EXISTS idx_merge_queue_merged_recent
  ON merge_queue (merged_at DESC) WHERE status = 'merged';
CREATE INDEX IF NOT EXISTS idx_merge_verifications_ticket
  ON merge_verifications (ticket_id, created_at DESC);

CREATE TABLE IF NOT EXISTS merge_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  merge_queue_id UUID REFERENCES merge_queue(id) ON DELETE SET NULL,
  verification_id UUID REFERENCES merge_verifications(id) ON DELETE SET NULL,
  provider TEXT,
  merge_commit_sha TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'acknowledged', 'rollback_requested', 'rolled_back', 'closed')),
  reason TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'high'
    CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  checks JSONB,
  rollback_url TEXT,
  notified_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

-- Postgres treats NULLs as distinct in a unique index, so this still allows
-- incidents without a verification while making ON CONFLICT (verification_id)
-- inferable.
CREATE UNIQUE INDEX IF NOT EXISTS uq_merge_incidents_verification
  ON merge_incidents (verification_id);
CREATE INDEX IF NOT EXISTS idx_merge_incidents_project_open
  ON merge_incidents (project_id, opened_at DESC)
  WHERE status IN ('open', 'acknowledged', 'rollback_requested');

-- The extended check comes from 069; add the verification notification type.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'question', 'run_succeeded', 'run_failed', 'budget_exceeded',
    'git_review', 'merge_verification_failed'
  ));
