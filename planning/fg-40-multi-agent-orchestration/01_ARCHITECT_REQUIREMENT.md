# 01 — Requirements (fg-40)

## Problem

The harness executes one builder/reviewer/fixer workflow per ticket on one
branch. Large or mixed tickets cannot be split into dependency-aware tasks,
parallelized in isolated workspaces, or integrated from validated handoffs
without risking overlapping edits. `fg-155` provides per-ticket ephemeral
leases; no task-plan, task scheduler, handoff contract or integration/conflict
layer exists.

## Goals and non-goals

**Goals:** decompose one approved ticket into a bounded task graph, run tasks
in role-appropriate fresh fg-155 task leases/branches, validate versioned
handoffs, serialize or escalate conflicts, enforce per-task budgets and human
gates, and integrate verified task results through a backend service without
changing existing review/merge/autonomy gates.

**Non-goals:** cross-repo/multi-project graphs (`00` D1), peer-to-peer chat
(`D2`), task-graph UI/editor (`D3`), learned/adaptive re-planning (`D4`),
fixed-runtime task execution or nested multiple workers per lease (`D5`) or
per-task repo-profile overrides (`D6`).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Task runs can use a separate additive task-run path: `harness_runs.work_task_id` + purpose `task`, a `harness_task_leases` table (keyed by task), task-scoped `pool_leases` index and `startTaskRun`/task-lease methods, leaving ticket-level `harness_leases`/`assigned_runtime_id`/publish-evidence/`assertCanStart` invariants unchanged for taskless runs and explicitly adapted for task runs, with ticket-level reconciliation/reapers/notifications filtering/isolating `purpose='task'` rows and `harness_runs_fix_request_check` replaced for `task`. | Parallel or serial task runs cannot start, claim leases, or avoid ticket build-run guards; a larger run/lease redesign is required. | `045_harness_runs.sql`, `066_harness_run_fix_purpose.sql`, `HarnessRunService`, `HarnessBudgetService.assertCanStart`, `092_pool_leases.sql`. | open |
| A2 | Closed roles `planner`/`worker`/`reviewer` plus backend service actor cover task execution; `merger` stays fg-139-only and no runtime role is added. | New role/grant model or extra auth surface required. | `AgentNodeService.ROLES`, `056_agent_fleet.sql`, `085_autonomy_canary.sql`, fg-54/139. | open |
| A3 | Existing sandbox/profile, git publishing, review/fix loop, readiness, traceability, baseline/autonomy gates and merge queue can be reused for task/combined verification and integration without weakening them. | Task execution could bypass checks or require gate changes. | `HarnessTicketProcessor`, `WorkspaceManager`, `ReviewGateService`, `MergeQueueService`, `PhaseService`, `AutonomyRiskService`, fg-32/34/36/45/51/52/139/156. | open |
| A4 | Every orchestrated task requires a fresh fg-155 pool lease through `PoolSchedulerService` admission/provisioning/spawn (same caps/fair-share/kill-switch/model/fg-42 privacy checks); fixed-runtime deployments run the existing taskless flow only while orchestration is off. | Task execution needs a different isolation/runtime design or new spawn path. | `PoolSchedulerService.claimEligibleLeases`/`spawnQueuedLeases`, `DockerPoolDriver`, `PoolConfig`, `HarnessPrivacyService`, fg-155. | open |
| A5 | fg-38 budget/usage and fg-41/42 event/privacy services can attribute usage/events to `work_task_id` and enforce a task cap via the existing run reservation/metering path. | Task budgets cannot enforce per-task caps or stop live spend/publish. | `HarnessBudgetService.assertCanStart`, `HarnessUsageService`, `harness_usage`, `HarnessEventService`, `HarnessPrivacyService`. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Task roles map to closed runtime roles and enforced permissions: architect=`planner` (read-only), builder/fixer=`worker` (scoped write), reviewer=`reviewer` (read-only); integrator is a backend service actor and `merger` remains fg-139-only. Task credentials are bound to one task/ticket and denied non-task/sibling routes; only worker tasks write. | Role/auth tests reject write/approval/other-task access by planner/reviewer/lease tokens and prove worker leases write only within declared task scope. |
| FR2 | Persist a bounded, versioned task graph for an approved ticket: plans/tasks carry role, title, inputs/outputs, dependencies, bounded write scopes, base revision/branch, acceptance checks, budget and approval state; DAG validation rejects cycles, missing deps, invalid roles/scopes, oversize graphs and malformed plans. | Unit/route/migration tests validate DAG bounds, version increments, project/ticket scoping, malformed/cyclic rejection and plan approval state. |
| FR3 | Execute every task in a fresh fg-155 task lease with an isolated task branch/workspace/token (`work_task_id` on lease/run and `harness_task_leases`), one task per lease, routed through `PoolSchedulerService` admission/spawn; taskless single-agent leases/runs keep current behavior. | Lease/scheduler/migration/reaper tests assert isolated task workspace/branch/token, admission/privacy/kill-switch reuse, task ticket-reaper/reconcile isolation, task lease cleanup, no duplicate claim and taskless compatibility. |
| FR4 | Persist versioned, validated handoff artifacts containing plan/artifact reference, diff summary, findings (severity/path/line/message), verification/test report, decisions and residual risks/open questions; bounded and token/prompt-free; malformed/oversized handoffs fail closed and curate dependent context. | Handoff tests cover schema versions, checksums, findings/artifact validation, malformed/oversized/secret-sentinel rejection and dependent context assembly. |
| FR5 | Scheduler executes ready tasks in topological order with bounded per-project/global parallelism, priority/fairness, idempotent claim, bounded retries and default-off flag; orchestration disabled or single-T1 plan still uses the task lease path when enabled; taskless pickup/startRun is denied while a non-terminal work plan exists and otherwise unchanged. | Scheduler tests cover topological order, fairness/priority, claim idempotency, retry caps, disabled mode, single-T1 plan behavior, taskless-vs-plan pickup exclusion and crash recovery with durable state. |
| FR6 | Detect and serialize conflicting path ownership: canonicalize/validate write scopes, prevent overlapping scopes running concurrently, compare actual diffs before integration and escalate unresolved semantic/overlap conflicts. | Conflict tests cover glob/path normalization, overlap serialization, traversal/escaping rejection, runtime diff overlap detection and escalation/no-duplicate-push. |
| FR7 | Verify each task independently inside its sandbox using bounded acceptance checks, then re-verify the combined integration result before handing off to the existing review/merge path. | Verification tests prove task failure blocks integration, combined checks run after integration, evidence is recorded and failing integration stays human-reviewable. |
| FR8 | Enforce per-task/role/project budgets and quotas using task-attributed fg-38 accounting: task budget cap is propagated into run reservation/metering, usage is stored against `work_task_id`, and breach stops/fails the task with no publish/further spend while preserving siblings. | Budget tests cover task cap propagation, task vs project/day cap breach, no publish/spend after breach, sibling preservation and human re-plan/retry. |
| FR9 | Enforce human gates: authorized human/project member approves plans, baseline/risky declared scopes and actual task/integration diffs via fg-52/156 path classification, approval state is scoped to plan/task/head SHA and audited; final review/merge stays with existing gates/queue and agents cannot approve, waive or merge. | Route/service/agent tests deny agent/non-member approvals, require approved plan before claim, require head-SHA baseline/risky approval before integration and preserve review/merge/autonomy gates. |
| FR10 | Isolate failures and partial completion: a failed/cancelled task blocks only dependents, completed handoffs/branches remain available, retries are bounded, and operator status/audit records bounded error codes without corrupting sibling tasks. | Failure tests cover failed task dependency blocking, sibling completion, bounded retry/dead-letter, partial-completion recovery and redacted audit/status records. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Security/authorization: project/task scoping on every read/claim/handoff/integration action; task-bound lease/runtime context denied outside its task/ticket; path traversal/symlinks and secret/PII leakage denied; fg-34 sandbox, fg-42 privacy and existing actor/baseline gates remain authoritative. | Cross-project/task/role/path/symlink/secret-sentinel tests, privacy/lease auth regressions and existing security suites pass. |
| NFR2 | Reliability/determinism/idempotency: bounded DAG/scheduler/claim operations, atomic lease/task/run transitions, duplicate tick safe, crash/lease-expiry recovery via durable run/task state isolated from ticket reconciliation, deterministic ordering and append-only audit/trace events. | Repeated/parallel tick tests prove one claim/run per task, recovery after crash, bounded queries/payloads and deterministic conflict/task ordering. |
| NFR3 | Compatibility/quality: orchestration off by default; taskless fg-32/33/155 single-agent flow, review/merge/autonomy contracts and default paths unchanged; additive migration with rollback; OpenAPI/typed client/validator/contract/tests updated; full backend/agent/frontend suites, lint, typecheck and build pass. | Migration rollback test, existing regression suites, generated API/validator contract checks and `bash scripts/verify-local.sh` pass. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New project/ticket-scoped work-plan/task/handoff/approval/status endpoints plus task lease/runtime claim/heartbeat/handoff contracts; existing routes unchanged; OpenAPI/client/validator regenerated. | Route/contract tests |
| Database/migrations | Additive `work_plans`/`work_tasks`/append-only `work_task_handoffs`/`work_task_approvals`, `harness_task_leases`, nullable `work_task_id` on `harness_runs`/`harness_usage`/`pool_leases`, widened purpose check and split active indexes; rollback preserved. | Migration/rollback tests |
| Frontend | No dedicated plan editor/graph UI (D3); generated client/type/validator artifacts and API contract tests updated. | typecheck/contract tests |
| Agent/harness | Task-mode execution (`WORK_TASK_ID`, branch/base/scope/handoff env allowlist), read-only planner/reviewer, sandbox verification, validated handoff; taskless loop unchanged. | Agent + backend tests |
| Permissions/auth | Human project membership for plan/risky approvals; task lease context includes `work_task_id` and is denied sibling/non-task routes; closed roles/service integrator unchanged. | Authorization/privacy tests |
| Background jobs/external calls | Scheduler/reaper reuses fg-155 loops with bounded task claims; existing provider/git/CI calls only; default off. | Service tests |
| Downstream tickets | Hosts future task-graph UI (D3), cross-repo graphs (D1); preserves fg-36/45/51/52/139/155/156 contracts. | 00 D1–D6 |
| Rollback | Disable `WORK_ORCHESTRATION_ENABLED`, revert routes/agent task mode and run migration rollback; taskless flow remains default. | migration rollback + runbook |

## Out of scope

- Cross-repo/multi-project graphs, peer-to-peer chat, task-graph UI/editor,
  learned/adaptive re-planning, fixed-runtime task execution/nested multiple
  workers per lease and per-task profile overrides (`00` D1–D6).

## Dependencies

- Depends on: `fg-30`, `fg-32`, `fg-33`, `fg-34`, `fg-36`, `fg-38`, `fg-41`,
  `fg-42`, `fg-45`, `fg-51`, `fg-52`, `fg-54`, `fg-139`, `fg-155`, `fg-156`.
- Blocks: `fg-30` Phase 3 residual multi-agent integration and future task-graph
  UX (`00` D3).
