---
id: "fg-105"
title: "Tune the Previous-Secret Cleanup Interval and Count Cleared Rows"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-06"
updated: "2026-12-06"
pr: 433
branch: "feat/fg-105-secret-cleanup-interval"
depends_on: ["fg-78"]
---

# 00 — Tune the Previous-Secret Cleanup Interval and Count Cleared Rows (fg-105)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-78` clears expired previous webhook secrets once at startup and then daily,
and only logs a count. `fg-78` D1 asks for a configurable interval and a metric
so operators can tune the loop and alert on the work it does. This ticket adds
`GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS` (validated like the other ints)
and a `git_webhook_previous_secret_cleanup_cleared_total` counter.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS` defaults to `86400` and is bounded `60–604800` at startup; the cleanup loop schedules from the env value when no explicit `intervalMs` is passed, keeping the immediate first pass. | Env tests cover the default, both boundaries and both sides; a fake-timer service test advances the configured interval and sees the next pass. |
| FR2 | Each successful pass adds the cleared row count to `git_webhook_previous_secret_cleanup_cleared_total`; a zero count or a failure records nothing. | The service test injects a metrics recorder and asserts it receives the resolved count; the failure test still logs and reschedules. |
| NFR1 | The explicit `intervalMs` override, immediate first pass, daily default, failure logging and timer cleanup are unchanged. | The existing `fg-78` cleanup tests pass unchanged. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `60–604800` matches the retention-cadence bounds and is safe for a lightweight `UPDATE`. | A valid deployment value would fail startup. | The range mirrors the retention interval (`fg-74`). |
| A2 | A counter is enough; no per-project labels are needed. | Operators could not break down by repo. | The deferred item asks for a cleared-rows metric only. |

## Change impact

`envValidation`, `GitProjectService`, a small metrics module, tests and docs. No
API, DB schema, frontend, agent-boundary, permission or deployment-shape change.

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
| Plan merged | #433 (plan and implementation together), merged `f668095b` | ☑ |
| Implementation completed | `b9f56f8c` (feature commit; final head `a854d0ce`) | ☑ |
| Verification results | `03` → Results (backend 201/2859; env validation 36; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Bounded batching if a future generation model stores more rows | fg-78 D2 | Operations | follow-up | open |

## Decisions needed from the user

*None; the default stays daily and the metric is a counter.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
