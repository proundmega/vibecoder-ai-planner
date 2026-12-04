# 03 — Implementation (fg-87)

## Plan

1. **Capture the committed result** — after `supersedeQueued`'s transaction,
   keep the returned `{entry, superseded}` and emit only when a row was
   cancelled.
2. **Emit best-effort** — one project-scoped event with both ids/heads, actor and
   provider/PR; log a failure and return the result unchanged.
3. **Register the type** — add `merge_queue.superseded` to the known types.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | Emit one supersede event after the transaction. |
| `backend/src/services/HarnessEventService.js` | MODIFY | Add `merge_queue.superseded` to the known types. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | FR1/FR2/NFR1 coverage and the events fake. |
| `backend/src/__tests__/harnessEventService.test.js` | MODIFY | Known-type assertion. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | Real-PG assertion that one supersede event is appended. |
| `planning/fg-87-merge-queue-supersede-event/*` | CREATE | This suite. |

Lane size: **5 code files**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG | `mergeQueueService.test.js`, `integration/mergeQueue.integration.test.js` | supersede emits one event with both rows/heads and actor; real PG appends it | unit command; `npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js --runInBand` |
| FR2 | Backend unit | same | rejecting sink leaves the enqueue result unchanged | same |
| NFR1 | Backend unit | same + `harnessEventService.test.js` | known type; no event for same-head/no-active; no raw error text | both files |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of one-event-per-supersede, best-effort failure and no-event paths. | — | — |
| 1 | independent reviewer | No blocking. NFR1's no-event claim was broader than the tests; fg-77 D1 said scheduled while its evidence said deferred; the trace id is fresh per event; best-effort still awaits the sink. | Added no-event assertions for the plain insert, same-head and rolled-back insert-failure paths; fg-77 D1 is now in review. Fresh trace and awaited emission are unchanged (not required). | passed; rebased to `301b75ca` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `e4ac3711` | Backend 199 suites / 2825 tests; real-PG mergeQueue 16/16; lint 0 errors | One project-scoped `merge_queue.superseded` event per committed supersede with both rows/heads and actor; best-effort emission; event/no-event/failing-sink/known-type paths covered. |
| 2026-12-03 | `b00fa40e` | mergeQueue 56/56; lint 0 errors; planning checks pass | Review follow-up: no-event assertions for the plain insert, same-head and rolled-back insert-failure paths; fg-77 D1 marked in review. |
| 2026-12-03 | `256894d5` | Jenkins PR-396; backend 199 suites / 2825 tests; real-PG mergeQueue 16/16; lint 0 errors | Merged as #396 (head `ced561f8`); closes `fg-77` D1. D1 (observability surface) remains deferred. |
