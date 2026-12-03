# 01 — Requirement (fg-82)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), deferred table (`00`).

## Problem

`MergeQueueService.processNext` maps every merge verdict to `markFailed`
(`backend/src/services/MergeQueueService.js:790-838`). A retryable error —
`MergeError`/`MergeBlockedError` with `details.retryable = true`, such as an
`unknown` mergeability state — therefore becomes a terminal `failed` row. The
worker’s `dueProjects` only selects `queued` rows, so nothing retries it. A
transient provider or state problem needs a human to enqueue the head again,
even though the approval and pinned head are unchanged.

## Goals

1. Requeue a retryable failure with exponential backoff until a bounded cap.
2. Never claim a requeued entry before its `next_attempt_at`.
3. Keep non-retryable failures and every merge safety gate unchanged.

## Non-goals

- Classifying more failures as retryable (`00` D1).
- A per-entry retry history UI (`00` D2).
- A manual bypass of the backoff window (`00` D3).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Only explicitly classified errors set `retryable = true`. | An unknown bug could loop; the cap still stops it. | Unit + real-PG retry tests; the unknown-error test stays non-retryable. | validated |
| A2 | A retry keeps the same approval, pinned head and checks. | A moved head must fail, not retry. | `processNext` re-runs `mergeability.check`; head-moved tests stay terminal. | validated |
| A3 | Claiming is the right attempt counter (a crash/lease loss is fg-68’s concern). | A reclaimed lease would not consume an attempt. | `attempts` increments on claim; stale reconciliation keeps its behavior. | validated |
| A4 | 3 attempts / 60s base is a safe default. | Too few retries for a slow provider; configurable. | Clamp tests (1–10, 5–3600s). | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A retryable failure requeues the entry while `attempts < MERGE_QUEUE_MAX_ATTEMPTS`, with `next_attempt_at = NOW() + min(base × 2^(attempts-1), 1h)`. | Unit: a retryable failure returns `retryScheduled: true`, the row is `queued` with `retryable = true`, and the update carries the delay. Real PG: attempt 1 is requeued with a future `next_attempt_at`. |
| FR2 | A requeued entry is invisible to `claimNext` and `dueProjects` until `next_attempt_at`. | Unit SQL assertions; real PG: `claimNext` returns `empty` before the window, then claims after it is made due. |
| FR3 | Each claim increments `attempts`; at the cap the failure is terminal; non-retryable failures remain terminal. | Unit: attempt 3 with cap 3 calls `markFailed` and not `markRetry`; raw/unknown errors stay terminal. Real PG: attempts 1→2→3, then `failed`. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Retries use the normal `processNext` gate (fresh mergeability, pinned head, approval, checks, audit, ticket transition); the manual route and worker stay bounded. | A retry re-runs `mergeability.check`; a moved head still fails; `processDue` counts a retry separately and selects only 5 projects. |
| NFR2 | The migration is additive and backward compatible. | Existing rows default `attempts = 0` and are immediately due; rollback drops only the two columns and the index. |
| NFR3 | Misconfigured values cannot create a hot loop. | `MERGE_QUEUE_MAX_ATTEMPTS` clamps 1–10, `MERGE_QUEUE_RETRY_BASE_SECONDS` clamps 5–3600, delay caps at 1h; unit tests. |

## In scope

- `merge_queue` attempt/next-attempt columns, migration 076 and rollback.
- Claim/due filters, `markRetry`, worker summary and config.
- Unit + real-PG tests and docs.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | none — the response shapes are unchanged | readiness gate |
| Database/migrations | `merge_queue.attempts`, `next_attempt_at`, partial due index | `076_merge_queue_retry.sql` |
| Frontend | none | n/a |
| Agent/harness | none | n/a |
| Permissions/auth | none; the manual route keeps its gate | `api/git.js` |
| Background jobs | the opt-in worker retries due rows; manual `process` respects the window | `processDue`, `claimNext` |
| Downstream tickets | closes `fg-73` D1; fg-36 D14 then closes | `fg-36` register |
| Rollback | revert + migration rollback; queued retries keep working as normal rows | `076_..._rollback.sql` |

## Out of scope

- Broader retry classification — see `00` D1.
- Retry history UI — `00` D2.
- Backoff bypass — `00` D3.

## Dependencies

- Depends on: fg-73 (#354), fg-77 (#372).
- Blocks: fg-36 D14 closure.
