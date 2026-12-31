---
id: "fg-175"
title: "Authorization and Readiness API Hardening"
status: in_review
priority: "P1"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 663
branch: "feat/fg-175-authorization-api-hardening"
depends_on: ["fg-45", "fg-47"]
---

# 00 — Authorization and Readiness API Hardening (fg-175)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Three deferred hardening items remained open: `fg-45` D4 project read helpers
ignored the caller id, `fg-47` D11 returned a resolved pass shape when the
second-pass decision was `run=false`, and `fg-45` D9 made the enforce-mode
backlog readiness check N+1. This suite closes all three without a migration.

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
| Plan merged | Planning suite added in PR #663 (open, unmerged) | ☐ |
| Implementation merged | PR #663 (open, unmerged) | ☐ |
| Verification results | `03` Results rows (2026-12-30) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Reuse the bounded readiness projection in other bulk readers beyond `findBacklog` | self | Performance | none | open |

## Decisions needed from the user

*No decisions require user input; once merged, the changes close existing fg-45
D4/D9 and fg-47 D11 deferred items using their documented contracts.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved and re-reviewed.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
