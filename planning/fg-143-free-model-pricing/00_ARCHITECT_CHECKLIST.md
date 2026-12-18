---
id: "fg-143"
title: "Free Model Pricing Update"
status: planned
priority: "P1"
effort: "Small"
scope: "Backend"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-17"
pr: null
branch: null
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
| D1 | Alert/telemetry when a configured model has no explicit price row and falls back to default | self | Observability | fg-143 follow-up | open |

## Decisions needed from the user

*No decisions require user input; the new free model is priced at zero per its provider tier.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
