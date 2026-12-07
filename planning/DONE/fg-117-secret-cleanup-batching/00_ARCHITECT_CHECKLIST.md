---
id: "fg-117"
title: "Bound the Previous-Secret Cleanup Batching"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-06"
updated: "2026-12-06"
pr: 457
branch: "feat/fg-117-secret-cleanup-batching"
depends_on: ["fg-78"]
---

# 00 — Bound the Previous-Secret Cleanup Batching (fg-117)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-78` clears every expired previous webhook secret in one `UPDATE ... RETURNING`
statement. That is fine for today's generation model, but `fg-78` D2 asks for
bounded batching if the table grows. This ticket clears in deterministic batches
of `GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE` (default 1000) with a per-pass cap of
`GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES` (default 20), so one pass cannot hold a
long lock over the whole table.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Each pass clears expired previous secrets in batches of `GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE` (default 1000, 1–1000), stops on a partial batch, and stops after `GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES` (default 20, 1–20). The method returns the total cleared; explicit `batchSize`/`maxBatches` options override env and are clamped; if a later batch fails, the error carries the already-committed count. | Tests cover a partial batch, the cap, env values and out-of-range clamping, the total return, and the committed count on a later batch failure. |
| FR2 | The bounded SQL updates only `webhook_previous_secret_encrypted`/expiry, orders by expiry and id, and leaves the current secret and live grace windows untouched. Both env keys are startup-validated with explicit ranges. | The SQL-shape test asserts the column and `LIMIT`/`ORDER BY`; env tests cover defaults, boundaries and both sides. |
| NFR1 | The immediate first pass, configured interval, explicit interval override, failure logging and timer cleanup are unchanged; the cleared-rows metric records committed rows even when a later batch fails. | The existing fg-78/fg-105 loop and metric tests pass; the new partial-failure test covers the committed count. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Each batch is atomic, and the cleanup loop is single-instance today. | Two instances could run overlapping batches. | No change to the existing loop; a multi-instance lock is deferred as D2. |
| A2 | 1000 rows × 20 batches matches the delivery-retention batching defaults. | A smaller/larger workload would need tuning. | Both values are env-tunable and match `fg-74`'s defaults. |
| A3 | Returning the total keeps the successful-pass log/metric contract; a failed pass carries the committed count for the caller, and no `capped` flag is needed. | Operators cannot tell a capped pass from a drained table. | Deferred as D1. |

## Change impact

`GitProjectService` (SQL, env resolvers, loop), `envValidation`, the two test
files, the Compose API environment and its wiring test, and env docs. No
database schema, route, frontend or agent-boundary change.

Failure modes and security:

- A failed batch rejects the pass with the committed count; the next tick retries from the same cutoff.
- The cap leaves older rows for the next pass rather than holding a long lock.
- The SQL still matches only expired previous-secret rows; no current secret is
  touched and no user input reaches the statement.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database schema, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #457 (plan and implementation together), merged `0bbb0deb` | ☑ |
| Implementation completed | `a88d058c` (feature commit; final head `81ea7cb1`) | ☑ |
| Verification results | `03` → Results (merged #457 203/2894; closeout head 203/2914; targeted 85/85; compose 7/7; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Log when a cleanup pass reaches the batch cap | self | Observability | fg-119 | in review (fg-119 #465) |
| D2 | Add a multi-instance advisory lock if cleanup ever runs in more than one process | self | Operations | follow-up | open |
| D3 | Per-project batching (the cleanup is global today) | self | Operations | follow-up | open |

## Decisions needed from the user

*None; the defaults mirror the delivery-retention batching and stay env-tunable.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
