---
id: "fg-79"
title: "Validate the Retention Alert Threshold at Startup"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-03"
pr: 380
branch: "feat/fg-79-retention-alert-env"
depends_on: ["fg-76"]
---

# 00 — Validate the Retention Alert Threshold at Startup (fg-79)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-76` added `GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD`, but the
value is read only when the retention loop ticks: a non-numeric value silently
falls back and a typo is invisible until alerting behaves unexpectedly.
`fg-76` D3 asks for the same startup validation the other retention integers
already have.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD` is startup-validated as a non-negative integer with default 3; a non-numeric or negative value fails startup like the other retention integers. Out-of-range positives still clamp to 1–100 at runtime. | `envValidation` tests assert the default, an accepted value and a rejected negative/non-numeric value. |
| NFR1 | The runtime resolver (`resolveFailureAlertThreshold`) keeps its default, clamp and fallback behavior; Compose forwarding is unchanged and `.env.example` only documents the startup/clamp behavior. | Existing retention tests pass unchanged; the Compose wiring test passes. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Failing startup on a non-numeric threshold matches the other retention variables. | A typo stops the API instead of silently using 3. | `fg-75` established the pattern; rollback reverts the entry. |
| A2 | Compose already forwards the value, so no deployment change is needed. | Operators could not set it. | `docker-compose.yml` forwards it (default 3); the wiring test covers it. |

## Change impact

`n/a` — one `envValidation` entry and a documentation comment. No API, DB,
frontend, agent-boundary, permissions or deployment-shape change.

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
| Plan merged | #380, merged `891107af` | ☑ |
| Implementation completed | `cece17d7` (this PR) | ☑ |
| Verification results | `03` → Results (backend 199/2802; env validation 24; retention 33; wiring 7; lint 0 errors) | ☑ |
| Suite closed | #380, merged `891107af`; `fg-76` D3 closed; D1–D2 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Include the effective alert threshold in the startup cadence log | self | Observability | fg-99 | in review (fg-99 #415) |
| D2 | Strict integer parsing for env ints: `parseInt` accepts `3abc` as 3 and truncates `3.5`; reject them (ideally for every int variable) | review | Reliability | fg-81 | done (fg-81 #383) |

## Decisions needed from the user

*None; the behavior mirrors `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` and the fg-75 variables.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
