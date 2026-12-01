-- fg-36c2: priority merge queue.
--
-- One active entry per ticket and per (project, PR); terminal rows are kept as
-- history. The worker claims one due row at a time, so a merge that fails can
-- be retried without losing the human approval or the pinned head.
CREATE TABLE IF NOT EXISTS merge_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    pr_number INTEGER NOT NULL,
    head_sha TEXT NOT NULL,
    base_sha TEXT,
    merge_commit_sha TEXT,
    provider VARCHAR(20),
    method VARCHAR(16) NOT NULL DEFAULT 'squash'
        CHECK (method IN ('squash', 'merge', 'rebase')),
    priority INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(16) NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'merging', 'merged', 'failed', 'reverted')),
    attempts INTEGER NOT NULL DEFAULT 0,
    requested_by BIGINT,
    error TEXT,
    enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    merged_at TIMESTAMPTZ
);

-- One active entry per PR and per ticket; terminal rows are history.
CREATE UNIQUE INDEX IF NOT EXISTS uq_merge_queue_active_pr
    ON merge_queue (project_id, pr_number)
    WHERE status IN ('queued', 'merging');
CREATE UNIQUE INDEX IF NOT EXISTS uq_merge_queue_active_ticket
    ON merge_queue (ticket_id)
    WHERE status IN ('queued', 'merging');

CREATE INDEX IF NOT EXISTS idx_merge_queue_due
    ON merge_queue (status, next_attempt_at, priority DESC, enqueued_at);
