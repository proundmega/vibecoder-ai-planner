# 01 — Requirements (fg-66)

> Status, evidence, deferred scope and decisions live in
> `00_ARCHITECT_CHECKLIST.md`; the design lives in `02`; the work order and
> verification matrix live in `03`.

## Problem

`git_webhook_deliveries` is an append-only audit table. `fg-63` writes one row
per accepted delivery and `fg-65` reads it, but nothing deletes old rows or
reports the retained inventory. The table grows without bound, and an operator
cannot tell whether old deliveries are being pruned or whether the prune job is
healthy.

## Goals

- Bound the delivery audit table with a configurable, batched retention job.
- Expose the retained inventory and retention health in Prometheus.
- Keep the job off the request path and independent of the receiver.
- Make the first slice small: one global window, no API or frontend change.

## Non-goals

- No per-project retention overrides (D1).
- No export/archive before deletion (D2).
- No alert rules; the metrics are exposed, alerting is D3.
- No change to the receiver, audit API, ticket or notification behaviour.

## Requirements

| ID | Requirement | Acceptance statement |
|---|---|---|
| FR1 | A configurable retention window bounds the table. | `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` defaults to 90, is validated as a non-negative integer, and is forwarded by the Compose API service; rows with `received_at` strictly older than `now - days` are deleted, rows at or after the cutoff remain, and `0` disables deletion without stopping metric refresh (including through Compose). |
| FR2 | Pruning is batched, capped and idempotent. | Each statement deletes at most 1000 rows, one run performs at most 20 statements, a partial batch ends the run, a capped run leaves the remainder for the next run, and a second run with the same cutoff deletes nothing. |
| FR3 | Retention and inventory are observable. | A run increments `git_webhook_deliveries_purged_total`, sets `git_webhook_delivery_rows{outcome}` for `received`/`applied`/`ignored`/`failed`, sets `git_webhook_delivery_oldest_received_timestamp_seconds`, sets `git_webhook_delivery_retention_last_success_timestamp_seconds`, and increments `git_webhook_delivery_retention_failures_total` on failure. |
| FR4 | The job runs without operator action and cannot crash the API. | The API runs one pass at startup and one every 6 hours outside tests, unrefs the interval, logs a rejected pass, and keeps serving; the scheduler can be stopped deterministically in tests. |
| FR5 | Retention is global and does not damage other data. | Every project/repository is covered by the same cutoff, delivery rows from different projects are pruned in one run, and deleting a delivery never changes its ticket or notification rows. |
| NFR1 | The job reads only what it needs. | The only columns read are `received_at` and `outcome`; `payload_sha256`, request bodies, signatures and secrets are never selected or logged. |
| NFR2 | A failed pass is isolated and retryable. | A failed statement rejects the pass, increments the failure counter, leaves earlier committed batches deleted, and does not prevent the next scheduled pass; the API stays up. |
| NFR3 | Work per pass is bounded. | The deletion path reads at most 1000 rows per statement and 20 statements, and the cutoff is supported by the `received_at` index; the inventory sample is one aggregate scan of the retained window, and no long single transaction is used. |
| NFR4 | Tests run deterministically and the job can be disabled. | Unit tests inject `now`, retention days, batch size and max batches; integration tests use a real database; `NODE_ENV=test` does not start the scheduler; `0` disables deletion while still refreshing inventory metrics. |

## Acceptance criteria

1. An old delivery is deleted and a recent delivery is retained at the same
   cutoff; `0` deletes nothing.
2. More old rows than one batch are deleted over multiple statements, a capped
   run leaves the rest for the next run, and a second run is a no-op.
3. The Prometheus counters/gauges carry the values from the run, including zero
   values for absent outcomes.
4. The scheduler runs once immediately, every 6 hours and stops cleanly; a
   rejection is logged and does not throw out of the timer.
5. The migration adds and rolls back the `received_at` index.
6. `node planning/check-planning.js`, backend unit, backend lint and the
   real-DB integration suite pass.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `received_at` is the row's receipt time and is not backdated by the receiver. | A backdated row could be deleted early or retained late. | Migration 069 defaults `received_at` to `NOW()`; the receiver does not write it. |
| A2 | 90 days is a safe default for low-volume audit history. | A shorter default could hide a past incident; a longer one grows the table. | `00` decision 1; `0` is the explicit opt-out. |
| A3 | The table stays modest at one row per accepted delivery. | Very large tables would need more batches or a partition strategy. | `fg-63` FR8/`fg-65`; NFR3 caps a pass. |
| A4 | Deleting a delivery is safe for its ticket and notification. | A hidden foreign-key dependency could fail the delete. | `git_webhook_deliveries.ticket_id` is the child (`ON DELETE SET NULL`); tickets/notifications do not reference deliveries. |
| A5 | A global window is acceptable for the first slice. | Projects with different audit needs share one policy. | `00` decision 2; D1 tracks per-project overrides. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API | None; no route, controller, validator or OpenAPI change | `02` design |
| DB | Migration 074 adds `idx_git_webhook_deliveries_received_at`; no table/column change; rollback drops the index | `backend/src/migrations/074_*` |
| Auth/permissions | None; the job is internal and uses the existing pool | `02` security |
| Frontend | None; `fg-65` shows only the retained window | `02` rollout |
| Contract test | None; no response shape changes | `02` |
| Jobs/deployment | New startup + 6-hour pass; `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` is forwarded by `docker-compose.yml` (default 90), documented in `.env.example`/README and validated in `envValidation.js` | `backend/src/index.js`, `docker-compose.yml`, `.env.example`, `README.md` |
| Downstream | `fg-65` D1 is resolved; its viewer sees only rows inside the window. #339 should merge before #337/#340, or those suites must reconcile D1 | `00` relationship |
| Rollback | Set `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS=0` to stop deletion immediately; Compose forwards `0` unchanged; revert the scheduler/service; the index rollback is optional and safe | `02` rollout, `gitWebhookComposeWiring.test.js` |

## Out of scope

The deferred register in `00` owns the omitted work: per-project windows,
archival, alerting, tunable interval/batch envs and retention for other audit
tables.
