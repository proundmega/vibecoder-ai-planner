---
id: "fg-171"
title: "Quality Trends & Evaluations Dashboard (fg-37 D1 / fg-161 D1)"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 660
branch: "feat/fg-171-quality-trends"
depends_on: ["fg-37", "fg-161", "fg-159", "fg-41"]
---

# 00 — Quality Trends & Evaluations Dashboard (fg-171)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-37 shipped evaluation reports and a project trend endpoint, and fg-161
shipped the opt-in completion judge, but operators had no UI to view those
signals together with reviewer calibration and fg-159 behavioral QA outcomes.
This suite implements the fg-37 D1 and fg-161 D1 trends dashboards over the
existing stored data, without new tables, new model calls or fabricated scores.
True issue-category judge scoring remains a narrowed deferred follow-up (`D1`).

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for medium/high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry
      the requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan | `01`–`03` in PR #660 | ☑ |
| Implementation | PR #660 (`e2faeb78`) | ☑ |
| Verification results | `03` Results — full local verification plus matrix run | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | True issue-category judge scoring plus persisted structured complete/score/phase judge verdict events (no current stored data; additive agent event/scoring work only) | fg-161 D1 / self | Observability | fg-161 / fg-171 follow-up | open — dashboard shows only existing incomplete/failed judge outcomes and missing/failure reasons; complete verdicts and numeric scores stay null; no model calls or default behavior changed |
| D2 | Cross-project/global quality trends aggregation for super_admin (this delivery is project-scoped only) | self | Observability | fg-171 follow-up | open — UI exposes project selector only; no global data is shown to any role |
| D3 | Authoritative agent calibration upload path and richer charting/sparkline visualization | self / fg-37 | UI / Tooling | fg-37 follow-up | open — existing calibration runs with structured metadata render; no uploader or new chart dependency added |
| D4 | Persisted review/judge phase timeline derived from dedicated `judge.*` events once fg-161 emits them | self | Observability | fg-161 / fg-171 follow-up | open — current phase summary uses existing run failure context only |

States: `open`, `scheduled`, `done`, `dropped`.

## Decisions needed from the user

*No decisions require user input; the design follows existing patterns and exposes no global scope.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
