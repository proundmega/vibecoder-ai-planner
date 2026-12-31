---
id: "fg-169"
title: "Audit-Grade Repo Profile Events"
status: in_review
priority: "P1"
effort: "Medium"
scope: "Backend"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 658
branch: "feat/fg-169-profile-event-audit"
depends_on: ["fg-39"]
---

# 00 — Audit-Grade Repo Profile Events (fg-169)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-39 D10 added `repo_profile_events` as a best-effort operational log written
outside the profile mutation transaction with no append-only guard or bounded
retention. A failed event write still committed a profile change, a rolled-back
mutation could leave an orphan event, and direct SQL could rewrite or delete
history. This closes the fg-39 D18 audit gap without rewriting the fg-39 DONE
history.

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
| Plan merged | PR #658 (bundled with implementation) | ☐ |
| Implementation completed | PR #658 (`2d341df5`) | ☐ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Dedicated repo-profile event retention metrics/health endpoint and alerting (log counts are recorded now) | self | Observability | none | open |
| D2 | Explicit best-effort path for future non-critical profile telemetry, separate from append-only audit events | self | Audit | none | open |

## Decisions needed from the user

*No decisions require user input; the design follows the existing append-only
`harness_events` trigger and bounded retention patterns.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
