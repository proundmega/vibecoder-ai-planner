# 03 — Implementation (fg-84)

## Plan

1. **Emit after the outcome** — after `_reconcileEntry` returns (or throws), map
   the row and emit one `merge_queue.reconciled` event inside a best-effort
   wrapper.
2. **Keep the contract small** — project/ticket scope, queue id, provider/PR/head,
   outcome, `errorCode` and a boolean warning; no raw error text.
3. **Register the type** — add it to the known harness event types.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | Inject the event service; emit one event per reconciliation outcome. |
| `backend/src/services/HarnessEventService.js` | MODIFY | Add `merge_queue.reconciled` to the known types. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | FR1/FR2/NFR1 coverage and an events fake in the service helper. |
| `backend/src/__tests__/harnessEventService.test.js` | MODIFY | Assert the new type is known. |
| `planning/fg-84-merge-queue-reconcile-event/*` | CREATE | This suite. |

Lane size: **4 code files**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `mergeQueueService.test.js` | merged/failed/error rows each emit one event; no stale row emits none | `cd backend && npx jest src/__tests__/mergeQueueService.test.js --runInBand` |
| FR2 | Backend unit | same | a rejecting event service does not change the summary or throw | same |
| NFR1 | Backend unit | same + `harnessEventService.test.js` | known type; project scope/no run; payload has no raw error text | both files |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of one-event-per-row, best-effort failure and the project-scoped payload. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `e4129915` | Backend 199 suites / 2813 tests; real-PG mergeQueue 16/16; lint 0 errors | One project-scoped `merge_queue.reconciled` event per reconciled row; best-effort emission; merged/failed/error, no-row, failing-sink and known-type paths covered. |
