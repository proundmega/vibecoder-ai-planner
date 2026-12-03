# 02 — Design (fg-66)

> Requirements live in `01`; status, evidence and deferred scope live in `00`.
> This document owns the current-state audit, design, data access, metrics,
> failure modes, security considerations and rollout.

## Current state

- `git_webhook_deliveries` (migration 069) stores one row per accepted delivery
  with `received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` and
  `outcome CHECK (received|applied|ignored|failed)`.
- Indexes: `(project_id, received_at DESC)` and `(ticket_id, event_at DESC)`.
  Neither index can serve a global `received_at < cutoff` delete efficiently.
- `GitWebhookService` inserts and finishes rows; nothing deletes them.
- Retention patterns already exist for `harness_events` (6-hour purge,
  `HARNESS_EVENT_RETENTION_DAYS`) and agent tokens (24-hour purge, startup
  tick), both scheduled in `backend/src/index.js` outside `NODE_ENV=test`.
- Metrics use `backend/src/metrics.js` (`createCounter`, `createGauge`,
  `register`) and are exposed by `GET /metrics`.

## Design summary

```
API startup (non-test)
  └─ GitWebhookDeliveryRetentionService.start()
       ├─ run once now
       └─ every 6h (unref'd)
            └─ purgeExpired({ now })
                 ├─ cutoff = now - GIT_WEBHOOK_DELIVERY_RETENTION_DAYS
                 ├─ DELETE ... WHERE id IN (SELECT ... < cutoff LIMIT 1000)
                 │    repeat at most 20 times, stop on a partial batch
                 ├─ sample inventory (one scan)
                 └─ record metrics / last success
```

The job is internal, has no request input and never touches provider
credentials or delivery payloads.

## Retention policy

| Setting | Value | Rationale |
|---|---|---|
| `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` | 90 (default), validated non-negative integer | One quarter of audit history; low-volume table |
| `0` | Deletion disabled; inventory metrics still refreshed | Explicit keep-forever opt-out |
| Batch size | 1000 rows/statement | Bounds lock time and memory |
| Batch cap | 20 statements/run | Bounds a pass to 20,000 rows; the next tick continues |
| Interval | 6 hours; one pass at startup | Matches the harness event retention cadence |

## Data model and index

Migration 074 (additive, reversible):

```sql
CREATE INDEX IF NOT EXISTS idx_git_webhook_deliveries_received_at
  ON git_webhook_deliveries (received_at);
```

Rollback:

```sql
DROP INDEX IF EXISTS idx_git_webhook_deliveries_received_at;
```

No table or column changes. The index serves the global cutoff and the
`ORDER BY received_at, id` batch selection. It is a regular `CREATE INDEX`,
not `CONCURRENTLY`: the delivery table is expected to be modest and the
migration runs before the API serves traffic. For a very large table, build the
index concurrently outside the migration instead.

## Cutoff and batching

```sql
DELETE FROM git_webhook_deliveries
 WHERE id IN (
   SELECT id
     FROM git_webhook_deliveries
    WHERE received_at < $1
    ORDER BY received_at, id
    LIMIT $2
 );
```

- `$1` is the cutoff (`now - retentionDays`); `$2` is 1000.
- The comparison is strict, so a row exactly at the cutoff survives.
- The loop stops when a statement deletes fewer than the batch size or the
  cap is reached. Each statement is its own transaction; a later failure leaves
  earlier batches committed and the next pass resumes from the same cutoff.
- `capped` is reported when the cap was reached with a full final batch; it is
  diagnostic only and does not fail the pass. It can be true when exactly
  `maxBatches × batchSize` rows were removed, even if no rows remain.

## Metrics

| Metric | Type | Meaning |
|---|---|---|
| `git_webhook_deliveries_purged_total` | counter | Rows deleted by retention |
| `git_webhook_delivery_rows{outcome}` | gauge | Retained rows for `received`/`applied`/`ignored`/`failed` |
| `git_webhook_delivery_oldest_received_timestamp_seconds` | gauge | Oldest retained `received_at`; 0 when empty |
| `git_webhook_delivery_retention_last_success_timestamp_seconds` | gauge | Last successful pass |
| `git_webhook_delivery_retention_failures_total` | counter | Failed passes |

Inventory is sampled with one query:

```sql
SELECT
  COUNT(*) FILTER (WHERE outcome = 'received')::int AS received,
  COUNT(*) FILTER (WHERE outcome = 'applied')::int AS applied,
  COUNT(*) FILTER (WHERE outcome = 'ignored')::int AS ignored,
  COUNT(*) FILTER (WHERE outcome = 'failed')::int AS failed,
  MIN(received_at) AS oldest
FROM git_webhook_deliveries;
```

All four outcome labels are set on every pass, including zero, so a stale
series cannot survive after the last row of an outcome is deleted. The
inventory query is one aggregate scan of the retained window; NFR3 bounds the
deletion path, not this sample.

## Scheduler

`start({ intervalMs = 6h, service, log })` runs the pass immediately, sets an
unref'd interval and returns a stop function. `index.js` captures that function
and clears the interval in `gracefulShutdown`, like the other retention timers.
A rejection is caught and logged; it never escapes the timer. The stop function
also clears the interval for deterministic tests.

## Failure modes and recovery

| Failure | Behaviour |
|---|---|
| Invalid/negative retention env | Startup validation rejects it; the service falls back to 90 days if called directly |
| `0` retention | Deletion skipped, inventory metrics refreshed, pass reported `disabled` |
| Delete statement error | Pass rejects, failure counter increments, earlier batches remain, next tick retries |
| Inventory sample error | Pass rejects after deletion; metrics retry on the next pass, deletion is idempotent |
| Table empty | Sample returns zero counts and a null oldest; gauges are set to 0 |
| More rows than the cap | Pass reports `capped`; the next tick continues from the same cutoff |
| Migration not applied | The cutoff query still works but scans the table; the index is the performance control |
| API restart during a pass | Committed batches stay deleted; the next startup pass continues idempotently |

## Security considerations

- No request input; the job runs on the API's database pool with the same
  credentials as the receiver.
- SQL parameters are bound; the only values are the cutoff timestamp, the batch
  size and the fixed outcome labels.
- The service selects only `received_at` and `outcome`; it never reads
  `payload_sha256`, the request body, signature or secret.
- Logs contain the summary or error message only, never delivery identifiers or
  provider payloads.
- Deleting a delivery cannot delete a ticket or notification: the delivery is
  the child row (`ticket_id REFERENCES tickets ON DELETE SET NULL`).

## Rollout and rollback

- Default-on with a 90-day window; the first startup pass prunes any backlog.
- Observe `git_webhook_delivery_rows`, `..._purged_total`,
  `..._last_success_timestamp_seconds` and `..._failures_total`.
- To stop deletion immediately, set `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS=0` and
  restart (or revert the scheduler line). The index can stay; dropping it is
  safe but makes the cutoff scan slower.
- `fg-65` shows only the retained window; the audit API contract does not
  change.

## Review focus

- The cutoff is strict and uses `received_at`, not `event_at`.
- The batch loop is capped and each statement is bounded.
- A failure increments the failure metric and does not crash the API.
- All four outcome labels are reset on every pass, including zero.
- The migration is registered in array order with a rollback counterpart.
- No receiver/route/frontend files change.
