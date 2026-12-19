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
in role-appropriate isolated leases/branches, validate versioned handoffs,
serialize or escalate conflicts, enforce per-task budgets and human gates, and
integrate verified task results through a backend service without changing
existing review/merge/autonomy gates.

**Non-goals:** cross-repo/multi-project graphs (`00` D1), peer-to-peer chat
(`D2`), task-graph UI/editor (`D3`), learned/adaptive re-planning (`D4`),
multiple workers inside one lease (`D5`) or per-task repo-profile overrides (`D6`).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `pool_leases` and `harness_runs` can gain nullable `work_task_id` with split active unique indexes while preserving taskless leases/runs. | Parallel task execution needs separate durable tables or a break-compatible redesign. | `092_pool_leases.sql`, `045_harness_runs.sql` active-ticket indexes, `PoolLeaseService`, `HarnessRunService`. | open |
| A2 | Closed roles `planner`/`worker`/`reviewer` (and backend `manager`/service actor) cover task execution; `merger` stays fg-139-only. | New runtime role or grant model required. | `AgentNodeService.ROLES`, `056_agent_fleet.sql`, `085_autonomy_canary.sql`, fg-54/139. | open |
| A3 | Existing sandbox/verification, git publishing, review/fix loop, merge queue, readiness, traceability and autonomy gates can be reused per task/integration without weakening them. | Task execution could bypass checks or require gate changes. | `HarnessTicketProcessor`, `WorkspaceManager`, `ReviewGateService`, `MergeQueueService`, `PhaseService`, fg-32/34/36/45/51/52/139. | open |
| A4 | `fg-155` pool leases can host at most one task per fresh lease; fixed-runtime mode can run tasks sequentially as an opt-in fallback only if isolation holds. | Parallel tasks require a different isolation boundary. | `PoolSchedulerService`, `DockerPoolDriver`, fg-155 isolation design. | open |
| A5 | fg-38 per-run/project budgets and fg-41 event redaction can be attributed to task runs and handoffs safely. | Task budgets/observability need new accounting primitives. | `HarnessBudgetService`, `harness_usage`, `harness_events`, fg-38/41/42. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Task roles map to closed runtime roles and enforced permissions: architect=`planner` (read-only), builder/fixer=`worker` (scoped write), reviewer=`reviewer` (read-only); integrator is a backend service actor and `merger` remains fg-139-only. Only worker tasks write; planner/reviewer/task agents cannot approve plans or expand scope. | Role/authorization tests reject write/approval/expanded-scope attempts by planner/reviewer/non-owner actors and prove only worker leases write within bounded task scope. |
| FR2 | Persist a bounded, versioned task graph for an approved ticket: plans and tasks carry role, title, inputs/outputs, dependencies, bounded write scopes, base revision/branch, acceptance checks and budget; DAG validation rejects cycles, missing deps, invalid roles/scopes, oversize graphs and malformed plans. | Unit/route/migration tests validate DAG bounds, version increments, project/ticket scoping, malformed/cyclic rejection and plan approval state. |
| FR3 | Execute each task in an isolated task branch/workspace using a fresh fg-155 lease (one task per lease); parallel tasks never share a writable workspace or branch; taskless single-agent leases/runs keep current behavior. | Lease/scheduler tests assert per-task workspace/branch/token isolation, additive schema/index compatibility, cleanup and cross-task non-interference. |
| FR4 | Persist versioned, validated handoff artifacts (plan, diff summary, findings, test report, decisions, residual risks/open questions) bounded and token/prompt-free; malformed/oversized handoffs fail closed and valid handoffs feed dependent task context. | Handoff validation tests cover schema versions, deterministic checksums, malformed/oversized/secret-sentinel rejection and next-task context assembly. |
| FR5 | Scheduler executes ready tasks in topological order with bounded per-project/global parallelism, priority/fairness, idempotent claim, bounded retries and default-off feature flag; orchestration disabled or single-T1 plan preserves existing pickup/run behavior. | Scheduler tests cover topological order, fairness/priority, claim idempotency, retry caps, disabled mode and crash recovery with durable state. |
| FR6 | Detect and serialize conflicting path ownership: canonicalize/validate write scopes, prevent overlapping scopes running concurrently, compare actual diffs before integration and escalate unresolved semantic/overlap conflicts. | Conflict tests cover glob/path normalization, overlap serialization, traversal/escaping rejection, runtime diff overlap detection and escalation/no-duplicate-push. |
| FR7 | Verify each task independently inside its sandbox using its bounded acceptance checks, then re-verify the combined integration result before handing off to the existing review/merge path. | Verification tests prove task failure blocks integration, combined checks run once after integration, evidence is recorded and failing integration stays human-reviewable. |
| FR8 | Enforce per-task/role/project budgets and quotas using fg-38 accounting; budget breach stops/fails the task without further publish/spend, preserves completed tasks and requires human re-plan/retry. | Budget tests cover per-task cap, project/day cap breach, no publish/spend after breach and preserved prior task results. |
| FR9 | Enforce human gates: plan creation/approval requires authorized human/project membership, risky/baseline-path changes escalate for human approval, and final review/merge remains with existing gates and merge queue; agents cannot approve plans, waive gates or merge. | Route/service/agent tests deny agent/non-member approvals, require approved plan before task claim, escalate baseline/risky scopes and preserve review/merge/autonomy gates. |
| FR10 | Isolate failures and partial completion: a failed/cancelled task blocks only dependents, completed handoffs/branches remain available, retries are bounded, and operator-facing status/audit records bounded error codes without corrupting sibling tasks. | Failure tests cover failed task dependency blocking, sibling completion, bounded retry/dead-letter, partial-completion recovery and redacted audit/status records. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Security/authorization: project/task scoping on every read/claim/handoff/integration action; task agents cannot read/write outside declared scope or another project; path traversal/symlinks and secret/PII leakage are denied; sandbox boundaries and existing actor/baseline gates remain authoritative. | Cross-project/role/path/symlink/secret-sentinel tests and existing security regression suites pass. |
| NFR2 | Reliability/determinism/idempotency: bounded DAG/scheduler/claim operations, atomic lease/task transitions, duplicate tick safe, crash recovery via durable run/lease state, deterministic ordering and append-only audit/trace events. | Repeated/parallel tick tests prove one claim/run per task, recovery after crash, bounded queries/payloads and deterministic conflict/task ordering. |
| NFR3 | Compatibility/quality: orchestration off by default; taskless fg-32/33/155 single-agent flow, review/merge/autonomy contracts and default paths unchanged; additive migration with rollback; OpenAPI/typed client/tests updated; full backend/agent/frontend suites, lint, typecheck and build pass. | Migration rollback test, existing regression suites, generated API checks and `bash scripts/verify-local.sh` pass. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New project/ticket-scoped work-plan/task/handoff/status endpoints plus lease-task claim/heartbeat/handoff contracts; existing routes unchanged; OpenAPI/client regenerated. | Route/contract tests |
| Database/migrations | Additive `work_plans`/`work_tasks`/`work_task_handoffs`, nullable `work_task_id` on `harness_runs`/`pool_leases`, split active indexes; rollback preserved. | Migration/rollback tests |
| Frontend | No dedicated plan editor/graph UI (D3); generated client/type updates only unless minimal status read is added. | typecheck/contract tests |
| Agent/harness | Task-mode agent execution (branch/base/task id/scope/handoff), read-only role enforcement for planner/reviewer, task verification in sandbox; taskless loop unchanged. | Agent + backend tests |
| Permissions/auth | Human project membership for plan create/approve; closed runtime roles/service integ; lease/runtime credentials scoped to assigned task/ticket; no new runtime role. | Authorization tests |
| Background jobs/external calls | Scheduler/reaper reuses fg-155 loops with bounded task claims; no new provider calls except existing git/CI verification; default off. | Service tests |
| Downstream tickets | Hosts future task-graph UI (D3), cross-repo orchestration (D1); preserves fg-36/45/51/52/139/155/156 contracts. | 00 D1–D6 |
| Rollback | Disable `WORK_ORCHESTRATION_ENABLED`, revert routes/agent task mode and run migration rollback; taskless flow remains default. | migration rollback + runbook |

## Out of scope

- Cross-repo/multi-project graphs, peer-to-peer chat, task-graph UI/editor,
  learned/adaptive re-planning, nested multiple workers per lease and per-task
  profile overrides (`00` D1–D6).

## Dependencies

- Depends on: `fg-30`, `fg-32`, `fg-33`, `fg-34`, `fg-36`, `fg-38`, `fg-45`,
  `fg-51`, `fg-54`, `fg-155`.
- Blocks: `fg-30` Phase 3 residual multi-agent integration and future task-graph
  UX (`00` D3).
