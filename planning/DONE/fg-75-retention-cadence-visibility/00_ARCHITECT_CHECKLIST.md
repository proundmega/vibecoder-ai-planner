---
id: "fg-75"
title: "Retention Cadence Visibility"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-03"
pr: 370
branch: "feat/fg-75-retention-cadence-visibility"
depends_on: ["fg-74"]
---

# 00 — Retention Cadence Visibility (fg-75)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.
> Design lives in `03` only when a step needs it.

## Why this ticket exists

`fg-74` made the webhook delivery retention cadence tunable, but the three new
variables are read only when the loop resolves its interval, malformed values
silently fall back, out-of-range values are silently clamped, and nothing
records the cadence actually in effect. An operator cannot tell a typo from a
deliberate setting. This ticket validates the variables at startup and logs the
effective cadence once (`fg-74` D1).

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS`, `..._BATCH_SIZE` and `..._MAX_BATCHES` are startup-validated as non-negative integers with defaults 21600 / 1000 / 20; a malformed or negative value fails startup like the other integer variables. | `envValidation` tests assert defaults, an accepted value and a rejected negative/non-numeric value per key. |
| FR2 | `start()` logs the effective cadence exactly once: interval seconds, batch size, batch cap and retention days, including values clamped to the documented bounds. | The retention unit test sets out-of-range env values and asserts the emitted message with the clamped numbers. |
| NFR1 | The log is informational: sweep timing, explicit `intervalMs`/`batchSize`/`maxBatches` precedence and resolver fallbacks do not change. | Existing retention and compose-wiring tests pass unchanged; explicit arguments still win. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | One startup line is enough; per-pass logging would add noise without information. | Operators would need a log search instead of a metric. | `start()` logs once; `D1` tracks a structured signal if needed. |
| A2 | Failing startup on a malformed tuning value matches the other integer variables. | A typo stops the API instead of silently using the default. | `envValidation` follows `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS`; rollback reverts the entries. |

## Change impact

`n/a` — backend config validation and one startup log line only. No API, DB,
frontend, agent-boundary, permissions or deployment-shape change; Compose
already forwards the three variables.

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
| Plan merged | #370 (plan and implementation together), merged `d51f98ce` | ☑ |
| Implementation completed | `d51f98ce` (feature `c12c7704`, review fix `4f12fe7e`) | ☑ |
| Verification results | `03` → Results (backend 199/2777; retention 25; env validation 23; lint 0; Jenkins PR-370/3 SUCCESS) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Emit the effective cadence as a structured log field or metric instead of a message | self | Observability | fg-103 | in review (fg-103 #429) |
| D2 | Per-project retention overrides | fg-74 D2 | Operations | fg-74 | open |

## Decisions needed from the user

*None; the defaults and bounds stay those of `fg-74`.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
