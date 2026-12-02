---
id: "fg-69"
title: "Drain Bounded Verification Batches per Sweep"
status: done
priority: "P1"
effort: "Small"
scope: "Backend"
created: "2026-12-02"
updated: "2026-12-02"
pr: 349
branch: "feat/fg-69-verify-sweep-batches"
depends_on: ["fg-36"]
---

# 00 — Drain Bounded Verification Batches per Sweep (fg-69)

> Lightweight suite: a small backend follow-up with no API/DB migration,
> auth/permission, or agent-boundary change. Use the full templates when any of
> those apply.

## Why this ticket exists

fg-36d1's sweep processes at most 20 due verifications every 300s against a
900s deadline (fg-36 D15). A backlog can therefore outlive the deadline and
leave verifications pending much longer than intended. This ticket drains up to
a bounded number of full batches per tick instead of one.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A sweep processes up to `maxBatches` full batches of due rows. | With two full 20-row batches and a 5-row third batch, one sweep processes 45 rows in 3 batches and stops on the short batch; an empty batch stops immediately. |
| FR2 | The batch count is configurable and bounded. | `MERGE_VERIFY_MAX_BATCHES` (default 5, clamped 1–20) is passed by `index.js`; `sweep({maxBatches})` clamps the value and never loops unbounded. |
| NFR1 | A sweep remains bounded and isolates failures. | Total work is at most `limit × maxBatches`; a per-row error still lets the remaining rows/batches run and is counted. |
| NFR2 | Existing sweep side effects keep their once-per-tick behavior. | `reconcileMerged` and `reconcileIncidents` run once per sweep, not once per batch; the result keeps `processed`, `errors`, `reconciled`, `notified`, `verifications`. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A processed due row leaves the pending query (terminal or a later `next_check_at`). | A full batch would repeat the same rows up to `maxBatches`; the loop stays bounded but wastes work. | `runOne` claim/next-check behavior and tests. |
| A2 | A short batch means the due queue is drained for this tick. | The sweep would stop early and wait for the next tick. | Batch test with 2 full + 1 short batch. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, auth, permissions, agent | n/a — no route, migration, credential or permission change | readiness gate |
| Config | new `MERGE_VERIFY_MAX_BATCHES` (default 5) in `.env.example` and Compose | `index.js`, Compose |
| Backend service | `PostMergeVerificationService.sweep` loops bounded batches | `postMergeVerificationService.test.js` |
| Rollback | revert the change | git revert |

## Readiness gate (before implementation)

- [x] Scope is backend-only and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #349, merged `712f8215` | ☑ |
| Implementation completed | `cf4ff5b9` (review fix `a3af6267`, reviewed at `498c1500`) | ☑ |
| Verification results | `03` Results (backend 2704; real PG 276, 1 skipped; frontend 653) | ☑ |
| Suite closed | #349, merged `712f8215`; D15 closed; D1–D2 remain deferred | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Automatic queue/verification worker | fg-36 D14 | Reliability | let the D14 worker drain both queues; this bounded sweep remains the fallback | open |
| D2 | Adaptive batch size/backpressure | self | Reliability | size batches from the observed backlog/latency instead of a fixed cap | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default batches per tick | 1 / 5 / unbounded | 5 (up to 100 rows at the default limit), operator-tunable | Default (no answer needed) |
