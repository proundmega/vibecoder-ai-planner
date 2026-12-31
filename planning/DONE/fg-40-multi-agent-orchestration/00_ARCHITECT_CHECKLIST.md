---
id: "fg-40"
title: "Multi-Agent Orchestration"
status: done
priority: "P2"
effort: "Large"
scope: "Backend"
template: full
risk: "high"
created: "2026-10-31"
updated: "2026-12-30"
pr: 645
branch: feat/fg-40-multi-agent-orchestration
depends_on: ["fg-30", "fg-32", "fg-33", "fg-34", "fg-36", "fg-38", "fg-41", "fg-42", "fg-45", "fg-51", "fg-52", "fg-54", "fg-139", "fg-155", "fg-156"]
---

# 00 — Multi-Agent Orchestration (fg-40)

> **Full suite.** Owns status, readiness, deferred scope and user decisions.
> Requirements live in `01`, design in `02`, verification/results in `03`.

## Why this ticket exists

A ticket still runs one builder/reviewer/fixer chain on one branch. Large
tickets cannot be decomposed into dependency-aware tasks or run independent
build/verification work in parallel, and there is no validated handoff artifact,
task-level isolation or conflict policy. `fg-155` schedules one ephemeral lease
per ticket; `fg-40` adds the intra-ticket layer driving one or more isolated
task leases and integrating their results.

## Relationships

- **`fg-155`:** owns project-level pool admission, ephemeral leases, workspace/token isolation and reaping. `fg-40` adds `work_task_id` to `pool_leases`, routes task leases through `PoolSchedulerService` admission/provisioning/spawn, keeps one fresh workspace per task lease and splits active indexes for taskless/task rows.
- **`fg-33`/`fg-38`/`fg-41`/`fg-42`:** durable runs/checkpoints, budgets/routing, events/audit and privacy/redaction remain authoritative. Task runs add a separate `harness_task_leases` path and task-attributed budget/usage/event context while taskless runs keep current ticket leases/assignment/publish-evidence behavior.
- **`fg-54`/`fg-139`:** closed runtime roles stay `planner`, `worker`, `reviewer`, `merger`. Task roles map `architect -> planner`, `builder/fixer -> worker`, `reviewer -> reviewer`; `merger` stays fg-139-only and the integrator is a backend service actor, not a runtime role.
- **`fg-32`/`fg-36`/`fg-45`/`fg-51`/`fg-52`/`fg-156`:** review/fix loop, merge queue, readiness, traceability, baseline/autonomy/canary gates and audit sampling stay authoritative; `fg-40` never bypasses review, merge-queue, actor-separation or policy checks.
- **`fg-154`:** decomposes an idea into roadmap tickets; `fg-40` decomposes one approved ticket into executable tasks (different levels).

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #608 merged as `b2356365` | ☑ |
| Implementation merged | PR #645 (`f0051c37`, `fb366c76`, `4d302dcb`, `0e773a86`; merged `871b37ee`): migration `098`, services/routes/validators, agent task mode, generated API/validator, `05_RUNBOOK.md` | ☑ |
| Verification results | `bash scripts/verify-local.sh` passed; real PostgreSQL 098 apply/rollback/re-apply passed; `harnessRuns` real-PG integration 61 tests passed; review fixes `fb366c76`: work/pool/run suites 185 tests, agent 1712 tests, real-PG rollback with active task leases passed; rebased/final fixes `4d302dcb`: backend 291 suites/3881 tests, agent 1750 tests, real-PG rollback passed; round 4 `0e773a86`: revoked-lease/publish-check/usage-role/race/cache fixes with targeted regressions | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Cross-repository or multi-project atomic task graphs/integration | self | Scope | follow-up suite | open |
| D2 | Peer-to-peer agent chat/negotiation; orchestration remains a deterministic backend scheduler | self | Autonomy | deliberately excluded | open |
| D3 | Task-graph visualization and interactive plan editor UI beyond bounded API/status reads | self | UX | follow-up suite | open |
| D4 | Learned/adaptive re-planning or automatic scope expansion on failure/budget breach | self | Policy | follow-up suite | open |
| D5 | Fixed-runtime task execution without fg-155 task leases or nested multiple workers per lease; one task per fresh lease is the boundary | self | Isolation | deliberately excluded | open |
| D6 | Per-task repo-profile/image overrides beyond the ticket/project profile | self | Sandbox | follow-up suite | open |

## Decisions needed from the user

*No blocking decisions: orchestration is off by default (`WORK_ORCHESTRATION_ENABLED=false`), every task requires a fresh fg-155 pool lease (fixed-runtime task execution is deferred in D5), a human project member approves plans and baseline/risky task changes by head SHA, and the integrator is a deterministic backend service that only prepares the ticket integration branch; existing review, merge-queue and autonomy gates remain unchanged.*

## Completion gate

- [x] Every requirement is met and traced in `03` at the reviewed SHA.
- [x] `03` matrix is green and has a dated Results row.
- [x] Additive migration has rollback and taskless single-agent flow is unchanged.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merges and is moved to `DONE/`.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved and deferred register is current.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
