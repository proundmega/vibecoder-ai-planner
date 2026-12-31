---
id: "fg-179"
title: "Fleet Health Controls and Force-Clean-Restart"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 664
branch: "feat/fg-179-fleet-health-controls"
depends_on: ["fg-33", "fg-41", "fg-54", "fg-38"]
---

# 00 — Fleet Health Controls and Force-Clean-Restart (fg-179)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The agent fleet exposes node, runtime, run-heartbeat and model-verification
rows, but the fg-54 D13 fleet health alerts were never delivered and fg-33 D10
left operators with a manual runbook for stuck runs/leases. Operators need a
bounded, redacted health view and an explicit, audited force-clean-restart
action that cannot bypass publish, review, merge, autonomy, QA or security
gates.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled (fg-33 D10 and fg-54 D13).
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | pending (bundled with PR #664) | ☐ |
| Implementation merged | pending (PR #664 open) | ☐ |
| Verification results | `03` Results row | ☑ |

Plan and implementation are delivered in the same PR; the suite moves to
`done` only after merge.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Push alert delivery channels (email/webhook/chat) for fleet alerts | self | Observability | none | open |
| D2 | Persistent alert acknowledgement, history and trend retention | self | Observability | none | open |
| D3 | Frontend force-clean-restart control and operator audit viewer | self | UX | none | open |
| D4 | Time-series store for node/heartbeat/model-verification metrics | self | Observability | none | open |

## Decisions needed from the user

*No decisions require user input; the design reuses existing tables, the
existing reconcile gates and the append-only harness event audit, adds no
migration and keeps optional thresholds default-safe.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
