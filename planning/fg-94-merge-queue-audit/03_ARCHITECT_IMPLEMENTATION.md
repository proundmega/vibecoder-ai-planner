# 03 — Implementation (fg-94)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Carry the queue id into the merge audit** — add `mergeQueueId` to the
   merge gate and the queue call sites — verify: `mergeService.test.js`,
   `mergeQueueService.test.js`.
2. **Persist and read it end to end** — a queued merge with the real
   `MergeService`/audit store — verify: `mergeQueue.integration.test.js`.
3. **Verify the rollback producer** — existing `audit.rollback` coverage —
   verify: `harnessAuditService.test.js`, `postMergeRollbackService.test.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeService.js` | MODIFY | optional `mergeQueueId`; audit payload field. |
| `backend/src/services/MergeQueueService.js` | MODIFY | pass the claimed/reconciled queue entry id. |
| `backend/src/__tests__/mergeService.test.js` | MODIFY | `FR1` audit-payload case. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | assert the queue id is passed on both process paths. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | persisted `audit.merge` row for a queued merge. |
| `planning/fg-94-merge-queue-audit/*` | CREATE | This suite. |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D4 points at fg-94. |
| `planning/DONE/fg-41-harness-observability/00_ARCHITECT_CHECKLIST.md` | MODIFY | D5 points at fg-94. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite. |

No schema, API, generated-client, frontend or auth change.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/mergeService.test.js`, `mergeQueueService.test.js` | `FR1 records the merge-queue id when the queue calls the merge`; the two `processNext`/reconcile merge-call assertions | `cd backend && npx jest src/__tests__/mergeService.test.js src/__tests__/mergeQueueService.test.js --runInBand` |
| FR1 | Backend integration | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | `FR1 records the merge-queue id on the merge audit event` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js --runInBand` |
| FR2 | Backend unit | `backend/src/__tests__/harnessAuditService.test.js`, `postMergeRollbackService.test.js` | `exposes merge and rollback recorders for fg-36`; the rollback audit assertions | `cd backend && npx jest src/__tests__/harnessAuditService.test.js src/__tests__/postMergeRollbackService.test.js --runInBand` |
| NFR1 | Backend unit | `mergeService.test.js` | `still reports the merge when the audit event fails`; the existing direct-merge cases | same unit command |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/mergeService.test.js src/__tests__/mergeQueueService.test.js src/__tests__/harnessAuditService.test.js src/__tests__/postMergeRollbackService.test.js --runInBand
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the queue id pass-through, the audit payload and the persisted integration row. | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `367d1db8` | Backend 2830; merge/queue 86; integration queue 17; lint 0 errors | FR1/FR2/NFR1 pass: a queued merge persists one `audit.merge` row with `mergeQueueId`, the queue actor, PR/head and merge commit; a direct merge records `null`; the rollback audit producer is unchanged; a failed audit still returns the merge with a warning. No schema/API/frontend/auth change. |
