# 02 — Design (fg-40)

## Current state
- One ticket workflow runs per active run: `HarnessTicketProcessor` drives builder/reviewer/fixer passes on one ticket branch/workspace; `fg-32` owns the same-branch review→fix loop and `fg-36` owns queue/integration.
- `fg-33` provides durable `harness_runs`/leases/checkpoints, but `uq_harness_runs_active_ticket` allows one active run per ticket.
- `fg-155` provides fresh ephemeral project leases (`pool_leases`, `PoolSchedulerService`, `DockerPoolDriver`), but leases are taskless and `uq_pool_leases_active_ticket` allows one active lease per ticket; fixed runtimes remain supported and pool mode is opt-in.
- Closed runtime roles are `planner`, `worker`, `reviewer`, `merger` (fg-54/139); `fg-38` owns budgets/routing, `fg-39` profiles, `fg-45` readiness, `fg-51` traceability, `fg-52`/`fg-139`/`fg-156` autonomy, review and merge gates.
- No work-plan/task graph, task-level branch/workspace ownership, validated handoff artifact, task scheduler or backend integrator service exists.

## Design
### Storage and compatibility (additive migration)
- Add `095_work_orchestration.sql` + rollback registered after `094`: `work_plans` (id, ticket_id FK, version, graph JSONB, status, checksum, created/approved by/at, timestamps), `work_tasks` (id, plan_id FK, task_key, role/kind, title, depends_on, bounded write_scope, base_branch/base_sha, branch, acceptance checks JSONB, budget JSONB, status, attempt counters, error_code, timestamps) and append-only `work_task_handoffs` (task_id, attempt, schema_version, checksum, payload JSONB, created_at; no mutable updates/deletes).
- Add nullable `work_task_id UUID` to `pool_leases` and `harness_runs`; split active unique indexes into taskless (`... AND work_task_id IS NULL`) and task-scoped (`(ticket_id, work_task_id) ... AND work_task_id IS NOT NULL`). Taskless rows keep current one-active-per-ticket behavior; task leases reuse fresh workspace/volume/token isolation with generated names. Bound JSON sizes/counts, enforce object/array checks and redact handoffs; migrations never rewrite existing taskless rows.

### Plan/task contracts and authorization
- Add project/ticket-scoped routes under `/api/v1/tickets/:ticketId/work` and `/api/v1/projects/:projectId/work`: create/read/revise plan, human approve / reject / cancel plan, list tasks/handoffs/status, and lease/runtime task claim/heartbeat/handoff endpoints. Human plan create/approve requires `verifyToken` + project membership/`PROJECT_UPDATE` (agents forbidden); lease/runtime endpoints authenticate the existing lease/runtime token and bind to the assigned task/ticket.
- Plan graph is declarative data only; roles `architect|builder|fixer|reviewer` map to closed runtime roles (`planner`/`worker`/`worker`/`reviewer`). The integrator is backend service code (`integrator` actor), never a runtime role; `merger` remains fg-139-only.
- Validation: bounded nodes/edges/deps/strings/scopes, unique keys, no cycles, valid role/scope/budget/acceptance shapes; approval locks version/checksum/ actor; revision creates a new version, never mutates approved history. `WORK_ORCHESTRATION_ENABLED=false` default disables creation/claims.

### Scheduler, isolation and execution
- `WorkOrchestratorService` claims ready tasks in deterministic `(priority, position, task_key)` order under a bounded transaction/advisory lock, respecting dependencies/max readiness and per-project/global parallel caps. Overlapping normalized write scopes force serialization; claims create a fresh task-scoped `pool_leases` row (one task per lease; no shared writable workspace/cache/HOME/token) and task-scoped `harness_runs` row.
- Agent task mode (env `WORK_TASK_ID`, task branch/base SHA, bounded scope and handoff path) runs inside the fg-34 sandbox/repo-profile boundary. Planner/ reviewer modes are read-only; workers stage/verify changes and submit a validated handoff. Task branches use `vibecode/ticket-<ticketId>/<planVersion>/<taskKey>`; tasks never push to the integration/ticket branch. Fixed-runtime sequential fallback is only allowed for a single-task plan until parallel host isolation is proven; parallel mode requires fg-155 task leases.
- Retries are bounded per task (`max_attempts`); failure records a typed code and blocks only dependents. Crash/expiry reconciliation reuses lease/run recovery: expired active task leases are reaped, task state is requeued or failed by attempt budget, and duplicate scheduler ticks cannot double-claim. Budgets reuse fg-38 per-run/project/daily accounting; a breach fails/stops the task with no publish or further spend.

### Handoffs, verification and integration
- Versioned handoff schema v1: task id/attempt, role, status, branch, head SHA, diff summary (paths/counts), verification command results, decisions, residual risks and open questions; the service validates schema, sizes, SHA, role ownership and token/prompt redaction before persisting. Malformed or out-of-scope handoffs fail closed; dependent prompts receive only curated validated fields.
- Each task runs declared bounded verification commands in its sandbox and records evidence. Backend `WorkIntegrationService` integrates completed task branches in dependency order only after task/scope verification passes: it checks actual changed paths against claims/scopes, detects overlap/conflicts, merges/cherry-picks into the ticket integration branch and runs the combined verification checklist. Conflicts or failed combined checks block/escalate the plan/task; no silent overwrite.
- Integration produces a ticket branch/head SHA and evidence for the existing review/fix/readiness/traceability/merge-queue/autonomy path; fg-40 never calls provider merge directly or bypasses fg-139/fg-156 gates. Task/plan transitions emit bounded redacted events (existing harness event/audit stream) with project/ticket/plan/task/run correlation.

## Failure modes and recovery
| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Cyclic/oversize/malformed graph or scope traversal | Plan validation error | Reject with bounded errors; no rows/claims created | Fix plan and resubmit |
| Overlapping task scopes run concurrently | Scope normalization/overlap check; runtime diff check | Serialize overlapping scopes or escalate before integration | Approve serial plan or revise scopes |
| Cross-task/workspace leak | Lease/workspace/token isolation tests | Fresh task lease/volume/token; no shared writable paths; symlink/path checks | Kill lease, revoke token, inspect audit |
| Duplicate claim/tick or crash mid-task | Advisory lock/unique active indexes + expired lease state | One claim/run; reaper recovery; bounded retry/requeue | Retry/reap task or disable orchestration |
| Malformed/secret handoff | Schema/checksum/redaction validation | Fail closed without persisting payload; redact/log code only | Fix worker output/schema version |
| Task/combined verification fails | Sandbox/combined verification evidence | Block task/integration, preserve completed handoffs, escalate | Inspect evidence; fix or re-plan |
| Budget breach | fg-38 metering/cap check | Stop/fail task before publish/spend; preserve siblings | Raise budget or revise plan |
| Integration conflict or semantic overlap | Actual diff path overlap/merge conflict | Block integration, mark plan blocked, human escalation | Resolve manually or re-plan |
| Existing gates/autonomy disabled | Regression suites | Taskless flow untouched; default off; review/merge gates unchanged | Turn orchestration off/rollback |

## Security considerations
- Enforce authorization server-side on every plan/task/handoff/claim route: project membership for humans, no agent plan approval, lease/runtime token bound to one task/ticket, and no runtime role expansion (no new roles).
- Preserve closed roles/actor separation: planner/reviewer read-only, workers write only declared scopes, integrator is backend service code that cannot merge and has no model credential; fg-139/fg-156 gates remain authoritative.
- Reject path traversal/symlink escapes and canonicalize scopes; verify actual diff paths stay inside scope; one task per fresh fg-155/fg-34 sandbox/lease, no shared writable workspace/HOME/cache/volume/token; sanitized env/proxy rules unchanged.
- Handoff/event/plan payloads are bounded, schema-validated and redacted; no prompts, provider credentials, raw logs or secret sentinels in API/DB/UI.
- Plan revisions/approvals, task claims/retries/handoffs, budget stops and integration outcomes are append-only/bounded audit records; default off and additive rollback restores taskless behavior.

## Review focus
- Role/scope/lease isolation and server-side authorization; deterministic DAG/ scheduler/idempotent claims; conflict detection before/after execution; handoff validation/redaction; budget/failure isolation; compatibility with fg-155 taskless leases, fg-33 runs, review/merge/autonomy gates and migration rollback.

## Rollout
1. Sequential single-task orchestration (plan approval -> one task lease -> handoff -> task/combined verification -> existing review path), default off.
2. Add parallel independent tasks on fresh fg-155 leases, overlap serialization and recovery/retry tests.
3. Enable opt-in parallel orchestration per project after isolation/conflict evidence; validate with disposable multi-task fixture and full suites; roll back by disabling the flag, reverting code/routes/agent task mode and running migration `095` rollback.
