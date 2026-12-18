---
id: "fg-149"
title: "Live Jenkins Failure and Fix Drill"
status: planned
priority: "P2"
effort: "Medium"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-17"
pr: null
branch: null
depends_on: ["fg-140", "fg-31", "fg-32", "fg-36", "fg-141", "fg-142", "fg-143", "fg-147"]
---

# 00 — Live Jenkins Failure and Fix Drill (fg-149)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The live validation proved the worker → live Jenkins → reconcile → reviewer
happy path (PR #25, build #7 success). It did not prove the failure branch:
a failed exact-SHA Jenkins check blocking the gate, bounded redacted failure
context reaching reviewer/fix workers, and a fix commit producing a new green
build that unblocks merge. The CI UI/build-status surface also needs a recorded
live check.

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
| D1 | Multi-failure/parallel ticket drill against a second CI provider | self | Providers | fg-140 D3 | open |

## Decisions needed from the user

*No decision blocks the drill; a disposable job/marker is used without touching production projects.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
