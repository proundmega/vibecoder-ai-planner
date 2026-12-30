-- Migration: 098_work_orchestration.sql
-- fg-40: intra-ticket multi-agent work orchestration (plans, tasks, validated
-- handoffs, human approvals, task-run leases and task-attributed usage).
-- Additive only: taskless harness/pool flows keep their existing invariants.
-- Renumbered from the suite's original 095 slot because 095_user_api_tokens
-- and 096_ticket_archive are already registered on master and 097 is reserved
-- by the open fg-159 branch.

CREATE TABLE IF NOT EXISTS work_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  status VARCHAR(30) NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN (
      'pending_approval', 'approved', 'running', 'integrating',
      'completed', 'failed', 'cancelled', 'rejected'
    )),
  graph JSONB NOT NULL DEFAULT '{"tasks":[]}'::jsonb
    CHECK (jsonb_typeof(graph) = 'object'),
  base_branch VARCHAR(200),
  integration_branch VARCHAR(240),
  checksum CHAR(64) NOT NULL,
  created_by BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by BIGINT,
  approved_at TIMESTAMPTZ,
  rejected_by BIGINT,
  rejected_at TIMESTAMPTZ,
  rejection_reason VARCHAR(500),
  error_code VARCHAR(64),
  error_message VARCHAR(500),
  cancelled_by BIGINT,
  cancelled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ticket_id, version)
);

CREATE INDEX IF NOT EXISTS idx_work_plans_project_created
  ON work_plans(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_work_plans_ticket_version
  ON work_plans(ticket_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_work_plans_active_ticket
  ON work_plans(ticket_id)
  WHERE status IN ('pending_approval', 'approved', 'running', 'integrating');

CREATE TABLE IF NOT EXISTS work_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID NOT NULL REFERENCES work_plans(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  task_key VARCHAR(80) NOT NULL,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  priority INTEGER NOT NULL DEFAULT 0,
  role VARCHAR(20) NOT NULL
    CHECK (role IN ('architect', 'builder', 'fixer', 'reviewer')),
  runtime_role VARCHAR(20) NOT NULL
    CHECK (runtime_role IN ('planner', 'worker', 'reviewer')),
  title VARCHAR(240) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  depends_on JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(depends_on) = 'array'),
  write_scope JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(write_scope) = 'array'),
  base_branch VARCHAR(200),
  base_sha VARCHAR(80),
  branch VARCHAR(240) NOT NULL,
  acceptance_checks JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(acceptance_checks) = 'array'),
  budget JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(budget) = 'object'),
  status VARCHAR(30) NOT NULL DEFAULT 'pending'
    CHECK (status IN (
      'pending', 'ready', 'blocked', 'claiming', 'running',
      'awaiting_approval', 'completed', 'failed', 'cancelled', 'dead_letter'
    )),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_retries INTEGER NOT NULL DEFAULT 1 CHECK (max_retries >= 0 AND max_retries <= 10),
  claimed_runtime_id BIGINT,
  claim_lease_id UUID,
  error_code VARCHAR(64),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (plan_id, task_key)
);

CREATE INDEX IF NOT EXISTS idx_work_tasks_plan_position
  ON work_tasks(plan_id, priority, position, task_key);
CREATE INDEX IF NOT EXISTS idx_work_tasks_ticket_status
  ON work_tasks(ticket_id, status);
CREATE INDEX IF NOT EXISTS idx_work_tasks_project_status
  ON work_tasks(project_id, status);

-- Append-only handoffs/approvals intentionally carry no cascading FKs so
-- deleting a task/ticket cannot rewrite or cascade into immutable evidence.
CREATE TABLE IF NOT EXISTS work_task_handoffs (
  id BIGSERIAL PRIMARY KEY,
  project_id BIGINT,
  ticket_id BIGINT,
  plan_id UUID,
  task_id UUID,
  attempt INTEGER NOT NULL CHECK (attempt > 0),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  checksum CHAR(64) NOT NULL,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_work_task_handoffs_task_attempt
  ON work_task_handoffs(task_id, attempt DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_work_task_handoffs_ticket_created
  ON work_task_handoffs(ticket_id, created_at DESC);

CREATE OR REPLACE FUNCTION work_evidence_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE'
     AND current_setting('work.allow_evidence_purge', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '% rows may only be removed by retention', TG_TABLE_NAME;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_work_task_handoffs_append_only
  ON work_task_handoffs;
CREATE TRIGGER trg_work_task_handoffs_append_only
  BEFORE UPDATE OR DELETE ON work_task_handoffs
  FOR EACH ROW EXECUTE FUNCTION work_evidence_append_only();

CREATE TABLE IF NOT EXISTS work_task_approvals (
  id BIGSERIAL PRIMARY KEY,
  project_id BIGINT,
  ticket_id BIGINT,
  plan_id UUID,
  task_id UUID,
  plan_version INTEGER,
  attempt INTEGER,
  head_sha VARCHAR(80),
  scope_type VARCHAR(20) NOT NULL DEFAULT 'task'
    CHECK (scope_type IN ('plan', 'task', 'integration')),
  decision VARCHAR(20) NOT NULL CHECK (decision IN ('approve', 'reject')),
  actor_id BIGINT NOT NULL,
  reason VARCHAR(500),
  checksum CHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_work_task_approvals_task_created
  ON work_task_approvals(task_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_work_task_approvals_ticket_scope
  ON work_task_approvals(ticket_id, scope_type, created_at DESC);

DROP TRIGGER IF EXISTS trg_work_task_approvals_append_only
  ON work_task_approvals;
CREATE TRIGGER trg_work_task_approvals_append_only
  BEFORE UPDATE OR DELETE ON work_task_approvals
  FOR EACH ROW EXECUTE FUNCTION work_evidence_append_only();

CREATE TABLE IF NOT EXISTS harness_task_leases (
  work_task_id UUID PRIMARY KEY REFERENCES work_tasks(id) ON DELETE CASCADE,
  run_id UUID NOT NULL UNIQUE REFERENCES harness_runs(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  runtime_id BIGINT NOT NULL REFERENCES agent_runtimes(id) ON DELETE CASCADE,
  model TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_harness_task_leases_run
  ON harness_task_leases(run_id);
CREATE INDEX IF NOT EXISTS idx_harness_task_leases_expires
  ON harness_task_leases(expires_at);

ALTER TABLE pool_leases
  ADD COLUMN IF NOT EXISTS work_task_id UUID REFERENCES work_tasks(id) ON DELETE SET NULL;

ALTER TABLE harness_runs
  ADD COLUMN IF NOT EXISTS work_task_id UUID REFERENCES work_tasks(id) ON DELETE CASCADE;

ALTER TABLE harness_usage
  ADD COLUMN IF NOT EXISTS work_task_id UUID REFERENCES work_tasks(id) ON DELETE SET NULL;

-- Integration handoff evidence persisted on the ticket for the review path.
ALTER TABLE tickets
  ADD COLUMN IF NOT EXISTS integration_head_sha VARCHAR(80);

CREATE INDEX IF NOT EXISTS idx_pool_leases_work_task
  ON pool_leases(work_task_id) WHERE work_task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_harness_runs_work_task
  ON harness_runs(work_task_id) WHERE work_task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_harness_usage_work_task
  ON harness_usage(work_task_id) WHERE work_task_id IS NOT NULL;

-- Split the taskless active lease/run unique indexes from the task indexes.
DROP INDEX IF EXISTS uq_pool_leases_active_ticket;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_ticket
  ON pool_leases(ticket_id)
  WHERE state IN ('queued', 'spawning', 'running')
    AND work_task_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_task
  ON pool_leases(ticket_id, work_task_id)
  WHERE state IN ('queued', 'spawning', 'running')
    AND work_task_id IS NOT NULL;

DROP INDEX IF EXISTS uq_harness_runs_active_ticket;
CREATE UNIQUE INDEX IF NOT EXISTS uq_harness_runs_active_ticket
  ON harness_runs(ticket_id)
  WHERE status = 'running' AND work_task_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_harness_runs_active_task
  ON harness_runs(ticket_id, work_task_id)
  WHERE status = 'running' AND work_task_id IS NOT NULL;

-- Extend harness run purposes and replace the fix-request check so a task run
-- has a work_task_id and no fix_request_id while build/fix stay unchanged.
ALTER TABLE harness_runs DROP CONSTRAINT IF EXISTS harness_runs_purpose_check;
ALTER TABLE harness_runs
  ADD CONSTRAINT harness_runs_purpose_check
  CHECK (purpose IN ('build', 'fix', 'task'));

ALTER TABLE harness_runs DROP CONSTRAINT IF EXISTS harness_runs_fix_request_check;
ALTER TABLE harness_runs
  ADD CONSTRAINT harness_runs_fix_request_check CHECK (
    (purpose = 'build' AND fix_request_id IS NULL AND work_task_id IS NULL)
    OR (purpose = 'fix' AND fix_request_id IS NOT NULL AND work_task_id IS NULL)
    OR (purpose = 'task' AND fix_request_id IS NULL AND work_task_id IS NOT NULL)
  );
