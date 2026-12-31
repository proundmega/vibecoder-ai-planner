---
id: "fg-143"
title: "Free Model Pricing Update"
status: done
priority: "P1"
effort: "Small"
scope: "Backend"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-30"
pr: 586
branch: "feat/fg-143-free-model-pricing"
depends_on: ["fg-38", "fg-113", "fg-140"]
---

# 00 — Free Model Pricing Update (fg-143)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The OpenCode Go free route retired `beam-free`; the current free model is
`subq-savant-1.4-free`. No `model_prices` row exists for the new model, so the
live run priced it through the paid `default` fallback and recorded cost
instead of zero.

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
| Plan merged | PR #584 merged as `48e2480f` | ☑ |
| Implementation merged | PR #586 (`b671e602`; merged `077b515b`) | ☑ |
| Verification results | Backend `npm test` 237 suites / 3360 tests passed; `freeModelPricingMigration.test.js`, `freeModelPricingDocs.test.js`, `harnessBudgetService.test.js` passed; real-PG `harnessBudgetMigration` passed on disposable PostgreSQL; `npm run lint` 0 errors; planning checks passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Alert/telemetry when a configured model has no explicit price row and falls back to default | self | Observability | fg-143 follow-up | open |

## Decisions needed from the user

*No decisions require user input; the new free model is priced at zero per its provider tier.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
