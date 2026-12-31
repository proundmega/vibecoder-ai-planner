---
id: "fg-155"
title: "Ephemeral Multi-Project Worker Pool and Scheduler"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-18"
updated: "2026-12-30"
pr: 605
branch: "feat/fg-155-ephemeral-worker-pool-scheduler"
depends_on: ["fg-30", "fg-33", "fg-38", "fg-42", "fg-54", "fg-59", "fg-153"]
---

# 00 — Ephemeral Multi-Project Worker Pool and Scheduler (fg-155)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Scaling from one project to many currently means declaring project-bound
worker runtimes and keeping long-lived workers around. That is operationally
heavy and increases the blast radius of cross-project credentials, workspaces,
caches or secrets. The user wants a pool manager/scheduler that spins up an
**ephemeral worker per project work lease**, never reuses a worker/workspace
across projects, and destroys it after the run. `fg-155` owns project-level
pool scheduling and lifecycle; `fg-40` keeps ownership of intra-ticket task
graphs/worktree handoffs.

## Relationship to fg-40

`fg-40` reuses this suite's pool admission/provisioning/spawn and lease
isolation for intra-ticket tasks by adding nullable `work_task_id`, task-aware
lease claim/env allowlist and task-bound token context. Project-level
scheduling, fairness, pruning and reaping remain owned here; taskless leases
keep their current one-active-per-ticket behavior.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #602 merged as `359ed90d` | ☑ |
| Implementation merged | PR #605 (`abe6c592`; merged `8fc73709`) | ☑ |
| Verification results | `bash scripts/verify-local.sh` passed: backend 256 suites / 3520 tests with coverage; frontend 87 files / 828 tests with coverage; lint/typecheck/build, API contract, generated artifacts and planning checks; agent 1629 tests (10 skipped); `node planning/verify-matrix.js --suite fg-155 --timeout 900` 7/7 passed; migration 092 apply/rollback verified in a rolled-back pilot PostgreSQL transaction; live disposable two-project Docker isolation smoke passed (distinct containers/volumes, no bind/Docker socket, readonly rootfs, non-root 100:101, CapDrop ALL, no-new-privileges, own token only, no host sentinel, labels token-free, containers/volumes removed after cleanup) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Warm per-project cache/pool reuse (explicit opt-in only after isolation proof; default remains ephemeral) | self | Performance | follow-up suite | open |
| D2 | Multi-host/Kubernetes/remote scheduler beyond local Docker host pool | self | Infrastructure | follow-up suite | open |
| D3 | GPU/model-affinity scheduling and provider-local worker placement | self | Routing | follow-up | open |
| D4 | Workspace/session snapshot or resume across leases | self | Reliability | follow-up | open |
| D5 | More than one ticket/run per ephemeral worker container | self | Throughput | deliberately excluded | open |
| D6 | Advanced per-project weights/SLOs and capacity reservations | self | Scheduling | follow-up | open |
| D7 | In-ticket multi-agent task graph/worktree handoffs (owned by fg-40) | planning | Orchestration | DONE/fg-40-multi-agent-orchestration | done — via fg-40 (#645, `871b37ee`) |

## Decisions needed from the user

*Resolved: ephemeral workers are the default and one worker/container is used
for one project work lease; no shared writable workspace, HOME, cache, volume
or long-lived credential is reused across projects. Existing fixed-runtime
deployments remain supported; pool scheduling is opt-in and off by default.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
