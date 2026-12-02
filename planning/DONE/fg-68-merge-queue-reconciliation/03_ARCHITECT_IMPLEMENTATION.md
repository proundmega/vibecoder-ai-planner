# 03 — Implementation (fg-68)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Confirm before failing** — re-claim expired `merging` rows and read the
   pinned review: merged → record; moved head → `MERGE_HEAD_MOVED`; same head
   still open/closed → `MERGE_TIMEOUT`; read error → retry — verify:
   `mergeQueueService.test.js`, `integration/mergeQueue.integration.test.js`.
2. **Finalize the ticket when possible** — a `human_approval` ticket goes
   through `MergeService.merge` (already-merged path); `done`/`deployed` keeps
   the row-only record; other phases record a warning — verify: unit +
   integration.
3. **Never bypass reconciliation** — `claimNext` stops failing expired rows;
   `request`/`processNext` reconcile one project row first; the background
   tick sweeps idle projects — verify: unit, integration, `index.js`.
4. **Evidence** — close fg-36 D12 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | `reconcileStale`/`_reconcileEntry`, stale re-claim, `claimNext` no longer fails blind, `request`/`processNext` reconcile first. |
| `backend/src/index.js` | MODIFY | run the global queue reconciliation on the post-merge tick. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | merged/finalize, row-only, warning, open, moved, read-error, empty, bounded claim. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | real-PG stale reclaim, merged-row recovery, concurrent reconcilers. |
| `planning/fg-68-merge-queue-reconciliation/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements and status. |
| `planning/fg-68-merge-queue-reconciliation/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and result. |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D12 points at fg-68. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | index the new suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Service unit | `backend/src/__tests__/mergeQueueService.test.js` | merged row → `merged`, provider SHA, verification; `human_approval` finalizes, `done` does not merge again | `cd backend && npx jest src/__tests__/mergeQueueService.test.js` |
| FR1 | Real PG | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | crashed merge recorded with `merged_at` and verification started | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js` |
| FR2 | Service unit | `mergeQueueService.test.js` | same head not merged → `MERGE_TIMEOUT`; moved head → `MERGE_HEAD_MOVED` | same |
| FR2 | Real PG | `integration/mergeQueue.integration.test.js` | expired open attempt fails and the next queued row is claimable | same |
| FR3 | Service unit | `mergeQueueService.test.js` | provider error leaves the row and counts an error | same |
| NFR1 | Service/real PG | both | bounded re-claim with `FOR UPDATE SKIP LOCKED`; concurrent reconcilers record once and start verification once | same |
| NFR2 | Service unit | `mergeQueueService.test.js` | `claimNext` does not fail expired rows; `request`/`processNext` reconcile first | same |
| NFR2 | Real PG | `integration/mergeQueue.integration.test.js` | a stale row is reconciled before the queued row is claimed | same |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/mergeQueueService.test.js
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js
cd backend && npm test
cd backend && npm run lint
cd frontend && npm test -- --run
cd frontend && npm run typecheck
cd frontend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None recorded; reviewed at `23b072ec` with backend 2685, real PG 274 (1 skipped) and frontend 636. | Merged as `a582c558` (#343); D12 closed in the fg-68 closeout. | passed; merged as `a582c558` (#343) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `6f9b7ec0` (reviewed at `23b072ec`), merged as `a582c558` (#343) | Backend 2685; real PG 274 (1 skipped); frontend 636; lint 0 errors | FR1/FR2/FR3/NFR1/NFR2 pass: a real merge is recorded with the provider SHA and verification starts, a `human_approval` ticket is finalized while `done` is row-only, a moved head/unmerged attempt fails with the right code, a provider read error is retried, expired rows are reclaimed with `SKIP LOCKED` (concurrent reconcilers record once), and a request/process pass reconciles before claiming. No migration, API or auth change. |
| 2026-12-02 | #346 closeout | `node planning/check-planning.js`; docs only | Moved to `DONE/`, marked done and closed fg-36 D12. No behavior change. |
