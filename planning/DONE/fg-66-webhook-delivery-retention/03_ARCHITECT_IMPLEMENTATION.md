# 03 — Implementation (fg-66)

> Requirements live in `01`; design and failure modes in `02`; status,
> evidence and deferred scope in `00`. This document owns the work order,
> per-file changes, verification matrix, review record and results.

## Work order

1. **Migration** — add the `received_at` index and its rollback; register 074
   after 073 in array order.
2. **Metrics** — add the delivery retention counters/gauges.
3. **Service** — resolve the window, run the capped delete loop, sample the
   inventory and record metrics; expose `start`/`stop` scheduling.
4. **Wiring/deployment** — validate `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS`,
   forward it in Compose, document it in `.env.example`/README, start the job
   in the non-test API startup path and capture its stop function for
   `gracefulShutdown`.
5. **Tests** — unit (window, batching, cap, metrics, scheduler, failure,
   Compose forwarding), real-DB pruning and migration index; env validation.
6. **Docs/indexes** — this suite, the `fg-63` D8 row and the fg-66 index rows.

Lane size: this is one coherent slice (migration, service, metrics, scheduler,
env wiring, unit and real-DB tests). It exceeds the 8-file/400-line review
guide because the migration, service and real-DB coverage cannot land
independently without a dead schema or untested code; tests and docs are
most of the diff.

## Per-file changes

| File | Action | Phase | Change |
|---|---|---|---|
| `backend/src/migrations/074_git_webhook_delivery_retention.sql` | CREATE | M | `received_at` index for the global cutoff |
| `backend/src/migrations/074_git_webhook_delivery_retention_rollback.sql` | CREATE | M | Drop the index |
| `backend/src/migrations/apply.js` | MODIFY | M | Register 074 after 073 |
| `backend/src/services/GitWebhookDeliveryMetrics.js` | CREATE | S | Counters/gauges and record helpers |
| `backend/src/services/GitWebhookDeliveryRetentionService.js` | CREATE | S | Cutoff, capped batching, inventory sampling, `start`/`stop` |
| `backend/src/index.js` | MODIFY | W | Start the retention job in the non-test startup block |
| `backend/src/utils/envValidation.js` | MODIFY | W | Validate `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` (default 90, non-negative) |
| `docker-compose.yml` | MODIFY | W | Forward `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` (default 90) to the API service |
| `.env.example` | MODIFY | D | Document the 90-day default and `0` keep-forever semantics |
| `README.md` | MODIFY | D | Env table row for the retention window |
| `backend/src/__tests__/gitWebhookComposeWiring.test.js` | MODIFY | T | Compose forwards the key; default 90 and explicit 0 preserved |
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | CREATE | T | FR1–FR4/NFR1–NFR4 unit and scheduler cases |
| `backend/src/__tests__/integration/gitWebhookDeliveryRetention.integration.test.js` | CREATE | T | FR1/FR2/FR5 real-DB pruning, cap and idempotency |
| `backend/src/__tests__/integration/gitWebhookMigration.test.js` | MODIFY | T | 074 registration, apply and rollback |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | T | Retention env default/zero/negative |
| `planning/DONE/fg-66-webhook-delivery-retention/*` | CREATE | D | This suite (moved to `DONE/` on closeout) |
| `planning/DONE/fg-63-webhook-review-state/00_ARCHITECT_CHECKLIST.md` | MODIFY | D | Point D8 at fg-66 (#339) |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | D | Point fg-63 D8 at fg-66 and add the fg-66 index row |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/gitWebhookDeliveryRetention.test.js`, `gitWebhookComposeWiring.test.js` | default 90 days; env override; Compose forwards the key, defaults 90 and preserves 0; strict cutoff; `0` disables deletion but refreshes metrics | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js src/__tests__/gitWebhookComposeWiring.test.js --runInBand` |
| FR2 | Backend unit + integration | `gitWebhookDeliveryRetention.test.js`, `integration/gitWebhookDeliveryRetention.integration.test.js` | 1000-row statements, partial batch stops, 20-statement cap, capped remainder, second run is a no-op | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookDeliveryRetention.integration.test.js --runInBand` |
| FR3 | Backend unit | `gitWebhookDeliveryRetention.test.js` | purged counter, all four outcome gauges, oldest gauge, last-success gauge, failure counter | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand` |
| FR4 | Backend unit | `gitWebhookDeliveryRetention.test.js` | start runs immediately, interval fires, stop clears, rejection is logged, and the next scheduled tick still runs | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand` |
| FR5 | Backend integration | `integration/gitWebhookDeliveryRetention.integration.test.js` | two projects are pruned in one run; deleting a delivery leaves its ticket and notification rows | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookDeliveryRetention.integration.test.js --runInBand` |
| NFR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | SQL never selects `payload_sha256`, body, signature or secret | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand` |
| NFR2 | Backend unit | `gitWebhookDeliveryRetention.test.js` | a failed statement rejects, increments failures, earlier deletions stay counted, and the next scheduled tick runs | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand` |
| NFR3 | Backend unit + migration | `gitWebhookDeliveryRetention.test.js`, `integration/gitWebhookMigration.test.js` | `LIMIT` and max statements bound the pass; 074 creates and rolls back the `received_at` index | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookMigration.test.js --runInBand` |
| NFR4 | Backend unit + env | `gitWebhookDeliveryRetention.test.js`, `envValidation.test.js` | injected `now`/window/batch/cap; scheduler not started by the test module; env default/zero/negative | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js src/__tests__/envValidation.test.js --runInBand` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js src/__tests__/envValidation.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
cd backend && npm run test:integration
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | Initial implementation reviewed locally | Unit/integration checks pass; deployment wiring and lane size documented. | — |
| 1 | reviewer | Blocking: `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` was not forwarded by Compose, so the documented `0` rollback and configurable window never reached the API. Non-blocking: NFR3 scan wording, NFR2 integration overstatement, migration headers said 073, the scheduler stop was discarded, fg-63 D8/fg-65 D1 sequencing, and the `capped`/index/`log` notes. | Added Compose/.env.example/README wiring and the forward/default/0 wiring tests; captured the stop in `gracefulShutdown`; scoped NFR3; narrowed NFR2 and added the next-tick test; fixed the headers; documented `capped`, the non-concurrent index and `log`; recorded the merge order and the D8 in-review state. Rebased onto `712f8215` (after #344/#349) and refreshed the counts; `fg-65` D1 is reconciled to #339. | #339 |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `8f023cd5` | Backend 197 suites / 2717 unit; integration 32 suites + 1 skipped / 281 tests + 1 skipped; lint 0 errors; planning check pass | FR1–FR5/NFR1–NFR4 pass: 90-day default with `0` opt-out, strict cutoff, capped 1000×20 batches, inventory/purge/failure metrics, startup + 6h scheduler with a logged rejection, global pruning with ticket/notification safety, and 074 apply/rollback. |
| 2026-12-02 | `836a15b8` | Backend 197 suites / 2720 unit; integration 32 suites + 1 skipped / 281 tests + 1 skipped; lint 0 errors; planning check pass | Review fix: `docker-compose.yml` forwards `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` (default 90, explicit 0 preserved), `.env.example`/README document it, and `gracefulShutdown` clears the retention timer. NFR3 is scoped to the deletion path, the NFR2 matrix is narrowed to the unit failure/next-tick evidence, the migration headers say 074, and the scheduler next-tick test is added. |
| 2026-12-02 | `01ce1b39` | Docs-only closeout; implementation counts unchanged (backend 197/2720 unit; integration 32 suites/281 tests, 1 skipped; lint 0 errors; planning check pass) | Suite closed: #339 merged as `01ce1b39`; fg-66 moved to `DONE/`, `status: done`, index rows added, and the fg-63 D8 “in review” qualifier removed. fg-65 D1 was already reconciled. |
