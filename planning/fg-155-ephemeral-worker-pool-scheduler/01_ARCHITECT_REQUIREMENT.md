# 01 — Requirements (fg-155)

## Problem

Worker runtimes are project-bound and long-lived: supervisor sections declare a
`project` per worker, `AgentConfig` carries a project hint, and the agent image
workspace/cache directories persist between runs. Running many projects in
parallel means allocating fixed runtimes per project and keeping reusable
worker state around, which is operationally heavy and risks cross-project
credit/secret/workspace leakage. The removed pool manager left validation/reap
hooks but no project-level scheduler.

## Goals and non-goals

**Goals:** add an opt-in pool scheduler that selects eligible work across
projects fairly under capacity/budget/kill-switch rules, creates a fresh
project-isolated ephemeral worker for each lease, binds that worker to one
project/ticket, revokes credentials and destroys workspace/container after
completion/failure/timeout/cancel, and reaps orphaned resources safely.

**Non-goals:** intra-ticket task graphs/worktrees/handoffs (`fg-40`), warm cache
reuse or multiple tickets per worker (`00` D1/D5), multi-host/Kubernetes/GPU
scheduling (`D2`/`D3`), workspace snapshot resume (`D4`) or advanced weighted
SLAs (`D6`).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | A pool runner can talk to Docker on the host through a restricted control connection outside workers; workers never receive the raw Docker socket. | Need a remote runtime/sandbox adapter or host manager service. | Compose `docker-proxy`/agent socket wiring, sandbox runner constraints and `agent/scripts` deployment patterns. | open |
| A2 | Existing worker execution can be bound to one assigned ticket via a new lease bootstrap mode while reusing `HarnessTicketProcessor` and publish/review/fix paths. | Need a deeper agent loop refactor or one-run supervisor mode. | `AgentApp` project polling, `TicketService.pickUpTicket`, `HarnessRunService`, worker API client. | open |
| A3 | Existing budget/concurrency/privacy services and runtime identity checks can authorize a short-lived lease-scoped worker token and be revoked on cleanup. | New auth/lease tables or middleware must be added first. | `HarnessBudgetService`, `agent_runtimes`/node grants, `auth` runtime middleware and `fg-42` privacy policy. | open |
| A4 | Project-level scheduling is independent of fixed node runtimes; both can coexist behind an opt-in flag. | Pool mode must replace existing supervisor deployment. | `agent/docker-compose.yml`, `AgentApp`/`SupervisorMain` and runtime declaration APIs. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add an opt-in pool scheduler service/loop that selects eligible tickets across visible projects using fair-share/priority ordering, global max-worker and per-project concurrency limits, project budgets, privacy/provider constraints and kill switches; it reserves a work lease atomically and never double-claims a ticket. | Scheduler tests with multi-project queues assert fair ordering/no starvation, per-project/global caps, budget/kill-switch denial, only eligible tickets, lease reservation/idempotent retry and no duplicate claims. |
| FR2 | Add ephemeral worker lifecycle: each lease creates a fresh isolated worker (container/runtime identity/workspace) for one project/ticket, injects only lease-scoped config and a short-lived revocable credential, and on completion/failure/timeout/cancel revokes credentials, destroys container/volumes/workspace and marks lease terminal; a periodic/startup reaper cleans orphans after crashes. | Lifecycle tests with fake Docker/runtime driver assert create→run→cleanup sequences for success/failure/timeout/cancel/orphan; container/volume/workspace/token/temp cleanup verified; no container reused across leases. |
| FR3 | Enforce strict project isolation: per-lease workspace/HOME/cache/temp paths are fresh and never shared across projects/leases; only project-scoped credentials/repo access are delivered after authenticated lease bootstrap; no raw Docker socket, host secrets or other project mounts/env/state; bounded/redacted audit events and token-free logs; lease-mode agent processes exactly the assigned project/ticket and exits. | Isolation tests with two projects/leases assert disjoint mounts/env/HOME/cache/workspace and denied cross-project APIs; sentinel secrets/token scan across env/logs/payloads; agent lease-mode test rejects other ticket/project IDs. |
| FR4 | Integrate pool workers with existing harness/ticket/review/CI/merge/autonomy paths: publish/review/fix/reconcile flows and exact-SHA merge gates remain unchanged; project concurrency/budget reservations are honored and released on lease end; fixed-runtime deployments keep working when pool mode is off; expose minimal pool lease status/events for `fg-153` observability. | Integration tests with fake pool driver + existing worker/fixture flows assert unchanged ticket state/PR/publish/review behavior, budget release on success/failure, fixed-mode regression tests pass, pool events emitted without secrets. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Security/isolation by construction: one project per container/lease; digest-pinned agent image, non-root/sandbox posture, no shared volumes or host Docker socket, short TTL/revocation lease token, sanitized env, no cross-project or secret leakage in logs/errors/audit. | Security/isolation tests + sentinel scan + config/compose tests; forged/expired/revoked lease tokens denied; cross-project API probes denied. |
| NFR2 | Reliability/recovery/bounds: heartbeats and lease expiry detect crashed workers; reaper cleans orphans at startup/periodically; graceful scheduler shutdown stops spawning and cleans active leases; disk/container/volume counts are bounded and failure is surfaced; no unbounded retries. | Crash/orphan/timeout/kill-switch/shutdown tests verify cleanup and no duplicate run pickup; bounded concurrency/queue/reap tests. |
| NFR3 | Observability/compatibility/quality: structured redacted pool events/metrics (lease queued/spawned/stdout-free duration/cleanup/failure, fairness counts); pool scheduler off by default; additive migrations/rollback; full backend/agent/frontend suites, lint/typecheck/build and deployment config tests pass. | Event/metric tests, off-mode regression tests, migration tests, full suites and compose/config checks. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New pool scheduler/lease status/events endpoints or internal manager contract; existing worker/ticket/git routes reuse lease auth; no breaking route changes. | Route/contract tests |
| Database/migrations | Additive `pool_leases` (+ ephemeral lease token metadata/labels, optional pool settings) and rollback; existing `agent_runtimes`/`harness_runs` remain compatible. | Migration/rollback tests |
| Frontend | Minimal read-only pool lease/queue status surfaced through `fg-153` Mission Control/project observability if needed; no new worker UI workflow. | Vitest/contract |
| Agent/harness | New lease bootstrap/single-ticket worker mode with existing `AgentApp`/`HarnessTicketProcessor`; project config/credentials fetched per lease; no persistent workspace/cache across leases; fixed supervisor mode unchanged. | Java tests + agent tests |
| Permissions/auth | New short-lived lease-scoped worker credential bound to project/ticket/role, revoked on lease terminal/expiry; scheduler service credential can spawn/cleanup only pool-labeled resources; no raw Docker socket to workers. | Auth/isolation tests |
| Background jobs/external calls | New opt-in pool scheduler loop + reaper + Docker control API; provider/repo calls remain existing broker paths; per-project budget reservations/leases. | Scheduler/lifecycle tests + compose |
| Downstream tickets | Provides pool visibility to `fg-153` and execution substrate for `fg-154` generated backlogs / `fg-156` autonomy; `fg-40` task graph can later schedule inside leases. | 00 D1–D7 |
| Rollback | Disable/stop pool scheduler, terminate/reap active leases, revert code and run additive migration rollback; fixed-runtime deployment remains the fallback. | migration rollback + runbook |

## Out of scope

- Warm cache/pool reuse, multi-host/Kubernetes, GPU affinity, snapshot resume,
  multi-ticket worker containers and advanced weighted scheduling (`00`
  D1–D6); intra-ticket task orchestration remains `fg-40`.

## Dependencies

- Depends on: `fg-30` (harness), `fg-33` (durable runs/leases), `fg-38`
  (budgets/concurrency), `fg-42` (privacy/redaction), `fg-54` (runtime fleet
  identity/roles), `fg-59` (storage cleanup), `fg-153` (portfolio visibility).
- Related: `fg-40` owns task graph/worktrees/handoffs within a ticket; this
  suite owns project-level pool scheduling and ephemeral worker lifecycle.
- Blocks: low-touch parallel execution across many projects.
