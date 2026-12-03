# 02 — Design (fg-82)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend service | yes | `backend/src/services/MergeQueueService.js` | `claimNext`/`dueProjects` select every `queued` row; a retryable failure is terminal `failed`. |
| Database table/column | yes | `backend/src/migrations/070_merge_queue.sql` | no attempt counter or next-attempt time |
| Backend route | yes | `backend/src/api/git.js` (`merge-queue/process`, `review/merge`) | no change needed; both use `claimNext` |
| Worker | yes | `backend/src/index.js` (`MERGE_QUEUE_INTERVAL_SECONDS`) | drains only due projects |
| Frontend/agent | no | n/a | not involved |

**Key insight:** backend-only extension of the existing queue; the retry is a
state transition on the same row, not a new table.

## Design summary

`attempts` increments inside `claimNext` when the row becomes `merging`.
`next_attempt_at` is cleared on claim and on any terminal transition. When
`processNext` catches a failure whose `details.retryable === true` and the
claimed entry has `attempts < MERGE_QUEUE_MAX_ATTEMPTS`, it calls `markRetry`:
the row returns to `queued`, keeps the error/checks evidence and gets
`next_attempt_at = NOW() + delay`. Otherwise it calls `markFailed` exactly as
today. Both `claimNext` and `dueProjects` add
`(next_attempt_at IS NULL OR next_attempt_at <= NOW())`, so a waiting row is
neither claimed nor selected by the worker.

The delay is `min(base × 2^(attempts-1), 1h)` with
`MERGE_QUEUE_RETRY_BASE_SECONDS` (default 60, 5–3600). The attempt cap is
`MERGE_QUEUE_MAX_ATTEMPTS` (default 3, 1–10). `processDue` reports `retried`
separately from `failed` so a working queue is not reported as failing.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · Requeue the same row with backoff | reuses the queue, history and gates; one migration | new due filter | chosen |
| B · New retry table / job | flexible scheduling | duplicates the queue and its gates | rejected |
| C · Immediate in-memory retry | no schema | lost on restart, hot loop, bypasses due selection | rejected |
| D · Keep entries `failed` and let the worker re-enqueue | no migration | loses the retry cap and needs a new approval/head decision | rejected |

## Data model & migrations

```sql
ALTER TABLE merge_queue
  ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_merge_queue_due
  ON merge_queue (next_attempt_at) WHERE status = 'queued';
```

- Migration: `backend/src/migrations/076_merge_queue_retry.sql`
- Rollback: `backend/src/migrations/076_merge_queue_retry_rollback.sql`
- Backfill: none — `DEFAULT 0` / `NULL` makes existing rows immediately due.
- Apply order: last in the `SQL_FILES` array after `075`.

## API contract

No route or response-shape change. `processDue`’s internal summary gains
`retried`; the manual `/merge-queue/process` and `/review/merge` responses are
unchanged. A manual `request` for a retryable failure still returns the typed
error while the row remains queued for the next due tick.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Retry storm | many retryable failures | attempts/next_attempt_at; `processDue.retried` | exponential delay, cap, 5 projects/tick | lower the cap or fix the provider |
| Duplicate claim | two workers tick together | row unique `merging` index + advisory lock | `FOR UPDATE SKIP LOCKED`; existing concurrency tests | none |
| Lease lost before `markRetry` | worker crash/reclaim | update returns no row | `markRetry` returns null and `markFailed` keeps the current row; fg-68 reconcile owns the lease | inspect the queue |
| Clock skew | host time drift | due window behavior | `NOW()` is database-side; both filters use it | fix host clocks |
| Misconfigured cap/base | env typo | clamp tests | 1–10 and 5–3600s clamps, 1h delay cap | correct env |
| Head moves during backoff | new commit/approval | next `processNext` | `mergeability.check` fails `MERGE_HEAD_MOVED`; terminal | re-enqueue the new head |

## Security considerations

- Authentication/authorization: unchanged; only the human merge route and the
  opt-in worker reach `processNext`.
- Input validation: the new env values are parsed and clamped in the service.
- Secrets/audit: no new secrets; `MergeService` still records the audit on a
  real merge, and a retry does not merge.
- Data exposure: errors/checks stay on the existing queue row; no new endpoint.

## Performance

- One partial index on `next_attempt_at` for `queued` rows; `dueProjects` can use it.
- `claimNext` is project-scoped, so it keeps the existing project/status index and applies the due predicate as a filter; the partial index is not required for that lookup.
- One extra row update per retryable failure; bounded by the cap.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| A retried entry keeps stale check evidence | misleading UI | `markRetry` stores the latest checks; the next attempt re-evaluates |
| Zero attempts on pre-existing rows | one immediate attempt | intended; they were already queued |
| Backoff longer than the lease | no conflict | lease applies only to `merging` rows |
| Worker off | entries wait | manual `process` still respects the window; D3 tracks a bypass |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Claim/due filters | a missing predicate would retry immediately | `FR2` unit + real-PG tests |
| Attempt accounting | off-by-one at the cap | `FR3` cap test (attempt 3 / cap 3) |
| Non-retryable behavior | must stay terminal | existing unknown-error test |
| Migration | additive/rollback | `076` SQL + migration test run |

## Rollout

1. Apply migration 076 (additive), deploy the backend, optionally set
   `MERGE_QUEUE_MAX_ATTEMPTS`/`MERGE_QUEUE_RETRY_BASE_SECONDS`.
2. Enable the worker (`MERGE_QUEUE_INTERVAL_SECONDS`) if it was off.
3. Rollback: revert the service; run `076_..._rollback.sql` if the columns must
   go (queued rows still process as normal).
