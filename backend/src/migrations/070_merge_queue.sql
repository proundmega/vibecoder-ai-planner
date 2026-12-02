-- Migration: 070_merge_queue.sql
-- fg-36c: per-project merge policy and the DB-backed merge queue.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS merge_method TEXT NOT NULL DEFAULT 'squash'
    CHECK (merge_method IN ('squash', 'merge', 'rebase')),
  ADD COLUMN IF NOT EXISTS merge_require_checks BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS merge_checks_required JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(merge_checks_required) = 'array');

CREATE TABLE IF NOT EXISTS merge_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  pr_number INT NOT NULL,
  provider TEXT,
  head_sha TEXT NOT NULL,
  base_branch TEXT,
  base_sha TEXT,
  merge_method TEXT NOT NULL DEFAULT 'squash'
    CHECK (merge_method IN ('squash', 'merge', 'rebase')),
  priority INT NOT NULL DEFAULT 0,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'merging', 'merged', 'failed', 'cancelled')),
  checks JSONB,
  merge_commit_sha TEXT,
  error_code TEXT,
  error TEXT,
  retryable BOOLEAN NOT NULL DEFAULT FALSE,
  enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  merged_at TIMESTAMPTZ
);

-- One active entry per PR and per ticket; terminal rows stay as history.
CREATE UNIQUE INDEX IF NOT EXISTS uq_merge_queue_active_pr
  ON merge_queue (project_id, pr_number)
  WHERE status IN ('queued', 'merging');

CREATE UNIQUE INDEX IF NOT EXISTS uq_merge_queue_active_ticket
  ON merge_queue (ticket_id)
  WHERE status IN ('queued', 'merging');

-- The queue processes one merge per project at a time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_merge_queue_one_merging
  ON merge_queue (project_id)
  WHERE status = 'merging';

CREATE INDEX IF NOT EXISTS idx_merge_queue_project_status
  ON merge_queue (project_id, status, priority DESC, enqueued_at);

COMMENT ON TABLE merge_queue IS 'fg-36c: serialized merge attempts with head-SHA pinning and check evidence';
COMMENT ON COLUMN merge_queue.head_sha IS 'Reviewed head pinned at enqueue; a move fails the entry';
COMMENT ON COLUMN merge_queue.checks IS 'Normalized check snapshot and gate verdict at merge time';
COMMENT ON COLUMN merge_queue.error_code IS 'Machine-readable failure code; error carries the message';
