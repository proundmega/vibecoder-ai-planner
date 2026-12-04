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
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | Real-PG assertion that one project-scoped event is appended. |
| `backend/src/__tests__/harnessEventService.test.js` | MODIFY | Assert the new type is known. |
| `planning/fg-84-merge-queue-reconcile-event/*` | CREATE | This suite. |

Lane size: **5 code files**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG | `mergeQueueService.test.js`, `integration/mergeQueue.integration.test.js` | merged/failed/error each emit one event; no stale row emits none; real PG appends one project-scoped merged event | unit command; `npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js --runInBand` |
| FR2 | Backend unit | same | a rejecting event service does not change the summary or throw | same |
| NFR1 | Backend unit | same + `harnessEventService.test.js` | known type; project scope/no run; payload has no raw error text | both files |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of one-event-per-row, best-effort failure and the project-scoped payload. | — | — |
| 1 | independent reviewer | No blocking findings. Non-blocking: an `error` outcome could publish an earlier retry’s `errorCode`; the outer-catch emission path had no test; the Results cited unreachable `e4129915`; the branch retained the fg-83 name; the NFR1 known-type assertion was not named. | False codes are now null for `error`; added a pre-existing-code and throwing-`_reconcileEntry` test; Results cite `e254f42d`; NFR1 is in the test names. The branch keeps `feat/fg-83-reconcile-event` because the PR head cannot be renamed in place; it is the only fg-83 reference. | passed at `4be5d0ea` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `e254f42d` | Backend 199 suites / 2813 tests; real-PG mergeQueue 16/16; lint 0 errors | One project-scoped `merge_queue.reconciled` event per reconciled row; best-effort emission; merged/failed/error, no-row, failing-sink and known-type paths covered. |
| 2026-12-03 | `7deae611` | Real-PG mergeQueue 16/16 (disposable DB) | Added an integration assertion that the merged reconciliation appends one `merge_queue.reconciled` row with project scope, no run and the merged outcome. |
| 2026-12-03 | `0d5fb274` | Backend 199 suites / 2814 tests; lint 0 errors | Review fix: `error` outcomes publish `errorCode: null`; a pre-existing retry code and a threw-`_reconcileEntry` path are covered; NFR1 labels the event tests. |
| 2026-12-03 | `3a6a2304` | Jenkins PR-390; backend 199 suites / 2814 tests; real-PG mergeQueue 16/16; lint 0 errors | Merged as #390 (head `0f1fbfc2`); closes `fg-68` D2. D1 (observability surface) remains deferred. |
