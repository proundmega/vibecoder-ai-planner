---
id: "fg-81"
title: "Strict Integer Env Parsing"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-03"
pr: 383
branch: "feat/fg-81-strict-int-env"
depends_on: ["fg-79"]
---

# 00 — Strict Integer Env Parsing (fg-81)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`envValidation` parses every `type: 'int'` variable with `parseInt`, so values
such as `3abc` are accepted as `3` and `3.5` is truncated. A typo therefore
looks like a valid setting instead of failing startup. This closes the review
follow-up recorded as `fg-79` D2.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Every `type: 'int'` env var accepts only ASCII digits after trimming; `3abc`, `3.5`, `+3`, `-3` and other non-digit forms are invalid. Accepted values are normalized to their decimal string (leading zeros removed) with surrounding whitespace trimmed. | Unit tests loop over every int key for each bad form (invalid with the key reported) and assert `' 008080 '` → `'8080'`. |
| NFR1 | Empty or whitespace-only values still use the configured default; existing valid values, the error shape (`key`, `value`, `expected: 'a positive integer'`) and the rest of startup validation are unchanged. | Existing env-validation tests pass unchanged; a whitespace-only test asserts the default. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | No deployment intentionally passes a decimal or suffixed integer for these variables. | Such a value would now stop startup instead of being silently truncated. | Every documented default is a plain integer; the strict rule is intentional. |
| A2 | Trimming surrounding whitespace is safe and matches how env files are read. | A deliberate space would be ignored (it never had meaning). | The normalized value is what the app stores and logs. |

## Change impact

`n/a` — one branch of `validateEnv` plus tests. No API, DB, frontend,
agent-boundary, permission or deployment-shape change.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #383 (plan and implementation together), merged `3136ad81` | ☑ |
| Implementation completed | `3136ad81` (feature `b91b00ac`; cleanup `133a4901`) | ☑ |
| Verification results | `03` → Results (backend 199/2805; env validation 27; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-key min/max validation in `envValidation` instead of the service-level clamps | self | Reliability | fg-91 | in review (fg-91 #405) |
| D2 | Reject integers above `Number.MAX_SAFE_INTEGER` | self | Reliability | fg-83 | done (fg-83 #389) |

## Decisions needed from the user

*None; strict digits is the documented integer contract.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
