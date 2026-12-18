---
id: "fg-142"
title: "Review Harness Provider Defaults"
status: planned
priority: "P1"
effort: "Small"
scope: "Agent"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-17"
pr: null
branch: null
depends_on: ["fg-31", "fg-138", "fg-140", "fg-145"]
---

# 00 — Review Harness Provider Defaults (fg-142)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The agent Compose definition did not forward `REVIEW_HARNESS_MODE`, so a local
reviewer defaulted to the legacy direct-API reviewer. With `opencode-go`, that
path omits the required `x-opencode-session` header and loops with
`MissingSessionID` 400 errors, posting noisy ticket messages until the harness
reviewer is enabled manually.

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
| D1 | Remove the legacy direct-API reviewer once all providers have harness parity | fg-31 D4 | Maintenance | fg-142 follow-up | open |

## Decisions needed from the user

*No decisions require user input; explicit `REVIEW_HARNESS_MODE` values remain supported.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
