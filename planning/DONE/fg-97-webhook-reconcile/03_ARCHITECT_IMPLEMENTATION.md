# 03 — Implementation (fg-97)

## Plan

1. Add a best-effort `_reconcileQueueAfterMerge(projectId)` helper that calls
   `MergeQueueService.reconcileStale({ projectId, limit: 5 })` and logs failure.
2. Call it after the applied transaction commits, only for `merged`.
3. Cover the trigger, the non-merge case and the failure isolation.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitWebhookService.js` | MODIFY | Post-commit merge reconcile hook. |
| `backend/src/__tests__/gitWebhookBinding.test.js` | MODIFY | FR1/FR2/NFR1 receiver coverage with a mocked queue service. |
| `planning/fg-97-webhook-reconcile/*` | CREATE | This suite. |

Lane size: **2 code files / 101 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhookBinding.test.js` | applied merge calls `reconcileStale` with the project | `cd backend && npx jest src/__tests__/gitWebhookBinding.test.js --runInBand` |
| FR2 | Backend unit | same | applied open does not call it | same |
| NFR1 | Backend unit | same | rejected reconcile keeps the delivery applied and logs a warning | same |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the merge trigger, the non-merge case and failure isolation. | — | — |
| 1 | independent reviewer | No blocking. A synchronous throw could reach the receiver catch after commit; the warning dropped the error message because the logger has no splat; the non-merge test did not assert the delivery was applied. | Wrapped the helper in try/catch and covered the sync throw; switched to a template literal; assert the non-merge delivery is applied. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `479e75e1` | Backend 200 suites / 2846 tests (binding 33); frontend 72/692; lint 0 errors | Applied merges start a project-scoped reconcile; non-merge events do not; a reconcile failure leaves the delivery applied and logs a warning. |
| 2026-12-05 | `0d3ad70e` | Backend 200/2847 (binding 34); lint 0 errors | Review follow-up: sync-throw isolation, message-bearing warning and the applied assertion for non-merge events. |
| 2026-12-05 | `9e8dcfea` | Jenkins PR-413; backend 200/2847 at the merge; frontend 72/692; lint 0 errors | Merged as #413 (head `c8334b6c`); closes `fg-68` D4. D1 (move the reconcile to the worker/queue) remains open. |
| 2026-12-05 | `9e8dcfea` | Real-PG `mergeQueue.integration.test.js` **17/17** on a disposable database | The reconcile target passes against real PostgreSQL; the webhook trigger itself stays unit-tested with a mocked service. |
| 2026-12-05 | `397954e3` | binding 34/34; backend 200/2847; lint 0 errors | Post-merge review nit: the reconcile warning names the project id, asserted in the async and sync failure tests. |
