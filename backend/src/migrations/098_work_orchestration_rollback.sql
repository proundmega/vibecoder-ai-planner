-- Rollback: 098_work_orchestration_rollback.sql
-- Removes only the additive fg-40 work orchestration objects. Task runs are
-- discarded; taskless harness runs/leases and pool rows are untouched.

DELETE FROM harness_runs WHERE purpose = 'task';

-- Parallel task leases may share one ticket. Terminate active task leases
-- before restoring the old unfiltered unique active-ticket index, otherwise
-- recreating the index fails on duplicate ticket_id keys.
UPDATE pool_leases
   SET state = 'cancelled',
       token_hash = NULL,
       token_expires_at = NULL,
       error_code = COALESCE(error_code, 'ORCHESTRATION_ROLLBACK'),
       finished_at = COALESCE(finished_at, NOW())
 WHERE work_task_id IS NOT NULL
   AND state IN ('queued', 'spawning', 'running');

DROP INDEX IF EXISTS uq_harness_runs_active_task;
DROP INDEX IF EXISTS uq_harness_runs_active_ticket;
CREATE UNIQUE INDEX IF NOT EXISTS uq_harness_runs_active_ticket
  ON harness_runs(ticket_id)
  WHERE status = 'running';

DROP INDEX IF EXISTS uq_pool_leases_active_task;
DROP INDEX IF EXISTS uq_pool_leases_active_ticket;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_leases_active_ticket
  ON pool_leases(ticket_id)
  WHERE state IN ('queued', 'spawning', 'running');

ALTER TABLE harness_runs DROP CONSTRAINT IF EXISTS harness_runs_fix_request_check;
ALTER TABLE harness_runs
  ADD CONSTRAINT harness_runs_fix_request_check CHECK (
    (purpose = 'build' AND fix_request_id IS NULL)
    OR (purpose = 'fix' AND fix_request_id IS NOT NULL)
  );

ALTER TABLE harness_runs DROP CONSTRAINT IF EXISTS harness_runs_purpose_check;
ALTER TABLE harness_runs
  ADD CONSTRAINT harness_runs_purpose_check
  CHECK (purpose IN ('build', 'fix'));

DROP INDEX IF EXISTS idx_harness_usage_work_task;
DROP INDEX IF EXISTS idx_harness_runs_work_task;
DROP INDEX IF EXISTS idx_pool_leases_work_task;

ALTER TABLE harness_usage DROP COLUMN IF EXISTS work_task_id;
ALTER TABLE harness_runs DROP COLUMN IF EXISTS work_task_id;
ALTER TABLE pool_leases DROP COLUMN IF EXISTS work_task_id;
ALTER TABLE tickets DROP COLUMN IF EXISTS integration_head_sha;

DROP TABLE IF EXISTS harness_task_leases;

DROP TRIGGER IF EXISTS trg_work_task_approvals_append_only
  ON work_task_approvals;
DROP TRIGGER IF EXISTS trg_work_task_handoffs_append_only
  ON work_task_handoffs;

DROP INDEX IF EXISTS idx_work_task_approvals_ticket_scope;
DROP INDEX IF EXISTS idx_work_task_approvals_task_created;
DROP TABLE IF EXISTS work_task_approvals;

DROP INDEX IF EXISTS idx_work_task_handoffs_ticket_created;
DROP INDEX IF EXISTS idx_work_task_handoffs_task_attempt;
DROP TABLE IF EXISTS work_task_handoffs;

DROP FUNCTION IF EXISTS work_evidence_append_only();

DROP INDEX IF EXISTS idx_work_tasks_project_status;
DROP INDEX IF EXISTS idx_work_tasks_ticket_status;
DROP INDEX IF EXISTS idx_work_tasks_plan_position;
DROP TABLE IF EXISTS work_tasks;

DROP INDEX IF EXISTS idx_work_plans_active_ticket;
DROP INDEX IF EXISTS idx_work_plans_ticket_version;
DROP INDEX IF EXISTS idx_work_plans_project_created;
DROP TABLE IF EXISTS work_plans;
