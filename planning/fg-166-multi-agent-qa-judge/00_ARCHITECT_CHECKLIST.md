---
id: "fg-166"
title: "Multi-Agent QA and Completion-Judge Reuse"
status: in_progress
priority: "P2"
effort: "Medium"
scope: "Backend + Agent"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: null
branch: "feat/fg-166-multi-agent-qa-judge"
depends_on: ["fg-40", "fg-159", "fg-161"]
---

# 00 — Multi-Agent QA and Completion-Judge Reuse (fg-166)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Milestone 3 of the fg-40 multi-agent delivery reused the single-agent safety
layers only partially: orchestrated tasks skipped the fg-161 completion judge,
and `WorkIntegrationService` moved the ticket into review without calling the
fg-159 QA enqueue hook. Large tickets could therefore integrate with neither
task-boundary completion evidence nor behavioral QA admission. This suite
reuses both existing layers at those boundaries, default-off and without
weakening review, merge, autonomy or QA gates.

## Relationships

- **`fg-40`:** owns task graphs, task leases/execution, validated handoffs and
  the backend integrator; this suite adds the opt-in fg-161 judge loop to the
  task executor and the fg-159 enqueue hook to integration completion. fg-40
  docs are not rewritten.
- **`fg-161`:** owns judge config, prompt builder/parser, tool-less JUDGE mode
  and runner; this suite reuses them and adds a bounded task-context block.
- **`fg-159`:** owns QA profiles/jobs, idempotent `enqueueForTicket` and
  required-pass gating; integration only enqueues for the integrated head.
- **`fg-32`/`fg-36`/`fg-52`/`fg-139`/`fg-156`:** fix loop, merge queue,
  autonomy/canary and actor-separation gates remain authoritative.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled by relationship notes without rewriting their history.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | bundled with implementation PR (branch `feat/fg-166-multi-agent-qa-judge`) | ☐ |
| Implementation completed | branch `feat/fg-166-multi-agent-qa-judge` (PR pending) | ☐ |
| Verification results | `03` Results row | ☐ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Task-boundary behavioral QA reuse beyond integrated-head enqueue (per-task QA jobs and task-level UI) | self | Testing | fg-159 follow-up | open |
| D2 | Shared evidence-collector extraction between taskless and task judge processors | self | Maintainability | follow-up | open |
| D3 | Task-level completion-judge calibration/trends against the fg-37 corpus | fg-161 | Observability | fg-37 / fg-161 | open |

## Decisions needed from the user

*No blocking decisions: the task judge reuses `HARNESS_GOAL_JUDGE` (default
off); integrated QA enqueue is idempotent and no-ops when the profile is
disabled or no PR URL/head exists; QA/judge never approve, merge or push.*

## Completion gate

- [ ] Every requirement is met and traced in `03` at the reviewed SHA.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] Default-off and taskless behavior are unchanged; no schema migration.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merges and is moved to `DONE/`.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved and deferred register is current.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
