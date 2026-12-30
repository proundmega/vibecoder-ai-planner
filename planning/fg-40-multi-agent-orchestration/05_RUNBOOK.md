# 05 — Runbook (fg-40 Multi-Agent Orchestration)

## Feature flag and prerequisites

Work orchestration is **off by default** (`WORK_ORCHESTRATION_ENABLED=false`).
Every task requires a fresh fg-155 pool lease, so enable orchestration only on a
deployment where pool mode is configured (`POOL_SCHEDULER_ENABLED=true`,
digest-pinned `POOL_AGENT_IMAGE`, `DOCKER_API_URL`/`AGENT_DOCKER_HOST`,
`POOL_BACKEND_URL`, `SANDBOX_MODE` and privacy/budget policies).

| Variable | Default | Purpose |
|---|---|---|
| `WORK_ORCHESTRATION_ENABLED` | `false` | Gates plan/task/claim/integration writes and scheduler ticks. Fixed-runtime deployments stay taskless. |
| `WORK_TASK_MAX_PARALLEL_PER_PROJECT` | `2` | Upper bound for concurrent task leases per project (also capped by pool/policy limits). |
| `WORK_HANDOFF_DIR` | `/tmp/work-handoffs` | Driver-side handoff path metadata prefix; the backend validates and stores the handoff artifact. |
| `WORK_INTEGRATION_DRIVER_MODULE` | unset | Optional Node module exporting `integrate({...})`, `diffTask({...})` and/or `verify({...})` for the backend integration driver. `diffTask` must return the actual git diff paths and checked-out head SHA (`{headSha, diffPaths}`) for the task branch; `integrate` must return the merged `headSha`, `diffPaths`, and may return `prUrl` (or the service attempts the provider review request via `GitProjectService`). Without the module integration fails closed as `VERIFIER_UNAVAILABLE`/driver unavailable; missing/mismatched actual diffs fail closed (`INTEGRATION_DIFF_UNAVAILABLE`/`HEAD_MISMATCH`/`INTEGRATION_DIFF_MISMATCH`/`DIFF_OUTSIDE_SCOPE`). |

Task leases receive only the bounded task env allowlist: `WORK_TASK_ID`,
`WORK_TASK_ROLE`, `WORK_TASK_PLAN_ID`, `WORK_TASK_BRANCH`,
`WORK_TASK_BASE_BRANCH`, `WORK_TASK_BASE_SHA`, `WORK_TASK_WRITE_SCOPE`,
`WORK_TASK_HANDOFF_PATH`, `WORK_TASK_ATTEMPT`. No prompts, provider keys or
prompt/ticket data are passed in the env; task context is read from the
task-bound backend endpoints.

## Rollout

1. Apply additive migration `098_work_orchestration.sql` (registered after
   `096_ticket_archive.sql`; renumbered from the planning draft's `095` slot
   because `095_user_api_tokens`/`096_ticket_archive` already occupy it and the
   open fg-159 branch reserves `097`). Verify `schema_migrations` records it and
   no ticket rows were changed.
2. Keep `WORK_ORCHESTRATION_ENABLED=false`. Deploy backend/frontend/agent. Verify
   taskless build/review/fix flows still work and no `work_plans` rows appear.
3. Create a disposable project/ticket and a pending plan through
   `POST /api/v1/tickets/:ticketId/work/plans`. Confirm default-off writes are
   denied while the flag is false.
4. Enable `WORK_ORCHESTRATION_ENABLED=true` (and pool mode). A human project
   member approves the plan (`POST .../plans/:planId/approve`). Confirm the
   taskless backlog pickup excludes the ticket while the plan is non-terminal.
5. Run one task (single-task plan), observe:
   - one fresh `pool_leases` row with `work_task_id` and one
     `harness_task_leases` row while running;
   - branch `vibecode/ticket-<id>/<planVersion>/<taskKey>` only (no task PR,
     no push to the integration/ticket branch);
   - a validated `work_task_handoffs` row produced after real OpenCode model
     execution and acceptance/verification check evidence (a missing
     executor or executable check fails closed). The task run owns a
     `harness_task_leases` row from start, the agent heartbeats/renews it,
     reports `harness_usage`/events, stops on a live budget breach or lease
     loss (including revoked/expired pool-lease tokens), uses the configured
     sandbox/repo-profile verification and passes
     `PublishingGuard`/`SecretLeakGuard`/privacy postflight plus a final
     task-lease assertion before pushing its task branch; all task roles
     (worker/reviewer/planner) report usage through the run usage route;
   - task/combined verification evidence and a `work_plans.graph.integration`
     record after `POST .../plans/:planId/integrate`; integration updates the
     ticket `branch_name`, `integration_head_sha` and `pr_url` (when the
     provider review request is created) for the existing review path.
6. Only after isolation/privacy/conflict/budget evidence on the disposable
   fixture, allow multi-task parallel plans. Baseline/risky declared scopes
   require human task approval before claim; baseline/risky actual diffs
   require human head-SHA approval (`.../tasks/:taskId/approvals` or
   `.../integration/approvals`) before integration.

## Health checks

- `GET /api/v1/projects/:projectId/work/plans`,
  `GET /api/v1/tickets/:ticketId/work/status` (operators); project/ticket scope
  and project membership are enforced.
- Scheduler: pool status/leases include rows with `work_task_id`; inspect
  `pool_lease_events` for `lease.admission_denied`, `lease.expired`, and
  cleanup events. `harness_events` contains closed `work.*` event types
  (`work.plan_created`, `work.task_claimed`, `work.handoff_recorded`,
  `work.task_failed`, `work.integration_completed`, `work.conflict_escalated`,
  …).
- Tasks: `work_tasks.status/error_code/attempts`; bounded error codes such as
  `LEASE_ENDED`, `LEASE_EXPIRED`, `RETRY_LIMIT`, `TASK_FAILED`,
  `BUDGET_EXCEEDED`, `TASK_VERIFICATION_FAILED`, `DIFF_OUTSIDE_SCOPE`,
  `APPROVAL_REQUIRED`, `INTEGRATION_APPROVAL_REQUIRED`,
  `COMBINED_VERIFICATION_FAILED`, `CONFLICT_OVERLAP`, `MERGE_CONFLICT`.
- Usage/budget: `harness_usage.work_task_id` attributes spend; a task breach
  finishes the task run as `budget_exceeded` with no handoff publish/further
  spend while completed siblings remain intact.
- Alerts: kill-switch/privacy denials, task dead-letters, conflict escalations,
  `work_plans.error_code='INTEGRATION_APPROVAL_REQUIRED'` or `failed`.

## Failure recovery

- **Stuck/expired task lease or run:** the fg-155 pool reaper expires the lease
  and `HarnessRunService.reapExpiredLeases` joins `harness_task_leases` for
  `purpose='task'`; the task is requeued (`pending`) or dead-lettered at the
  bounded retry cap. `WorkOrchestratorService.recover()` runs at the start of
  every orchestrator tick, requeues tasks whose lease/run vanished and marks
  dependents `blocked` without touching siblings. No manual DB edit is
  required; duplicate ticks/claims are safe. Cancelling a plan cancels its
  non-terminal tasks and moves active task leases to cleanup/fails active task
  runs so the ticket is not picked up taskless while task work is still live.
- **Failed task:** inspect `work_tasks.error_code`, latest handoff and
  `work_task_handoffs.payload.verification`; dependents are `blocked`. A human
  project member may retry with `POST .../tasks/:taskId/retry` or revise the
  plan to a new version; completed sibling branches/handoffs remain.
- **Approval required:** review the task/integration head SHA and recorded hits
  (`migrations`, `auth`, `secrets`, project deny paths), then approve/reject via
  the human-only approval routes. Agents, planner/reviewer runtimes and
  lease tokens receive 401/403; never widen their credentials.
- **Conflict/overlap:** actual diffs touching the same path in independent
  tasks, merge conflicts, or failed combined verification mark the plan failed
  and emit `work.conflict_escalated`/`work.integration_failed`. Resolve on a
  revised plan/head; the integrator never force-pushes or silently overwrites.
- **Task credential/sibling access:** task lease tokens are bound to one
  ticket/task and denied sibling tasks and non-task routes
  (`TASK_LEASE_SCOPE_DENIED`). Kill the lease/kill-switch if leaked and inspect
  `agent_node_auth_events`/`pool_lease_events`.
- **Dead-letter task run:** operator `POST /harness/runs/:runId/dead-letter`
  routes task runs through `deadLetterTaskRun` (cleans `harness_task_leases`,
  marks the task `dead_letter`, never touches ticket leases/assignment).

## Rollback

1. Set `WORK_ORCHESTRATION_ENABLED=false` and restart the API/scheduler. New
   plan/claim/integration writes fail closed; the pool reaper cleans active
   leases and task runs are failed/cleaned without touching taskless tickets.
2. Cancel or reject active plans with the human routes so their tickets are
   released to the taskless pickup path.
3. If code rollback is required, revert the fg-40 backend/frontend/agent
   changes. Taskless single-agent flow remains the default throughout.
4. If schema rollback is required, run
   `098_work_orchestration_rollback.sql`: it deletes only `purpose='task'` runs,
   terminates active task leases before restoring the unfiltered taskless
   active unique indexes, restores the build/fix purpose and fix-request
   checks, and drops `tickets.integration_head_sha`, `harness_task_leases`,
   `work_task_*`, `work_tasks`, `work_plans` and their triggers/indexes.
   Taskless harness, pool lease, ticket, review, merge-queue and autonomy
   tables are untouched (a real-PG rollback test covers multiple active task
   leases for one ticket).
