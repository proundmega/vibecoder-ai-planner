---
id: "fg-155"
title: "Ephemeral Multi-Project Worker Pool and Scheduler"
status: planned
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-18"
updated: "2026-12-18"
pr: null
branch: null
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

## Readiness gate (before implementation)

- [ ] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [ ] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [ ] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [ ] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [ ] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | pending | ☐ |
| Implementation completed | pending | ☐ |
| Verification results | pending | ☐ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Warm per-project cache/pool reuse (explicit opt-in only after isolation proof; default remains ephemeral) | self | Performance | follow-up suite | open |
| D2 | Multi-host/Kubernetes/remote scheduler beyond local Docker host pool | self | Infrastructure | follow-up suite | open |
| D3 | GPU/model-affinity scheduling and provider-local worker placement | self | Routing | follow-up | open |
| D4 | Workspace/session snapshot or resume across leases | self | Reliability | follow-up | open |
| D5 | More than one ticket/run per ephemeral worker container | self | Throughput | deliberately excluded | open |
| D6 | Advanced per-project weights/SLOs and capacity reservations | self | Scheduling | follow-up | open |
| D7 | In-ticket multi-agent task graph/worktree handoffs (owned by fg-40) | planning | Orchestration | fg-40 | open |

## Decisions needed from the user

*Resolved: ephemeral workers are the default and one worker/container is used
for one project work lease; no shared writable workspace, HOME, cache, volume
or long-lived credential is reused across projects. Existing fixed-runtime
deployments remain supported; pool scheduling is opt-in and off by default.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
