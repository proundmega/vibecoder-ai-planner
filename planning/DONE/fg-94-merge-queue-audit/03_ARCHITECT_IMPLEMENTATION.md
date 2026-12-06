# 03 — Implementation (fg-94)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Carry the queue id into the merge audit** — add `mergeQueueId` to the
   merge gate and the queue call sites — verify: `mergeService.test.js`,
   `mergeQueueService.test.js`.
2. **Persist and read it end to end** — a queued merge with the real
   `MergeService`/audit store — verify: `mergeQueue.integration.test.js`.
3. **Verify the verification and rollback producers** — the verification payload
   and the rollback dedupe/failure path — verify:
   `postMergeVerificationService.test.js`, `postMergeRollbackService.test.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeService.js` | MODIFY | optional `mergeQueueId`; audit payload field. |
| `backend/src/services/MergeQueueService.js` | MODIFY | pass the claimed/reconciled queue entry id. |
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | carry the queue id on the verification `audit.merge` payload. |
| `backend/src/__tests__/mergeService.test.js` | MODIFY | `FR1` queue-id case and the direct-merge `null` assertion. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | assert the queue id is passed on both process paths. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | persisted `audit.merge` row for a queued merge. |
| `backend/src/__tests__/postMergeVerificationService.test.js` | MODIFY | assert the verification audit payload carries the queue id. |
| `backend/src/__tests__/postMergeRollbackService.test.js` | MODIFY | rollback audit-failure warning case. |
| `planning/fg-94-merge-queue-audit/*` | CREATE | This suite (moved to `DONE/` on closeout). |
| `planning/THREE_WORKER_PLANS.md` | MODIFY | Record the accepted file-count overage. |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D4 points at fg-94. |
| `planning/DONE/fg-41-harness-observability/00_ARCHITECT_CHECKLIST.md` | MODIFY | D5 points at fg-94. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite. |

No schema, API, generated-client, frontend or auth change.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/mergeService.test.js`, `mergeQueueService.test.js`, `postMergeVerificationService.test.js` | `FR1 records the merge-queue id when the queue calls the merge`; the direct-merge payload records `mergeQueueId: null`; the verification audit payload records the queue id; the two `processNext`/reconcile merge-call assertions | `cd backend && npx jest src/__tests__/mergeService.test.js src/__tests__/mergeQueueService.test.js src/__tests__/postMergeVerificationService.test.js --runInBand` |
| FR1 | Backend integration | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | `FR1 records the merge-queue id on the merge audit event` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js --runInBand` |
| FR2 | Backend unit | `backend/src/__tests__/harnessAuditService.test.js`, `postMergeRollbackService.test.js` | `exposes merge and rollback recorders for fg-36`; the rollback audit assertions | `cd backend && npx jest src/__tests__/harnessAuditService.test.js src/__tests__/postMergeRollbackService.test.js --runInBand` |
| NFR1 | Backend unit | `mergeService.test.js`, `postMergeRollbackService.test.js` | `still reports the merge when the audit event fails`; `NFR1 still reports the rollback when the audit append fails`; the existing direct-merge cases | `cd backend && npx jest src/__tests__/mergeService.test.js src/__tests__/postMergeRollbackService.test.js --runInBand` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/mergeService.test.js src/__tests__/mergeQueueService.test.js src/__tests__/harnessAuditService.test.js src/__tests__/postMergeVerificationService.test.js src/__tests__/postMergeRollbackService.test.js --runInBand
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the queue id pass-through, the audit payload and the persisted integration row. | — | — |
| 1 | independent reviewer | FR1's direct-null case was claimed but not asserted; the ledger was stale and said Requested; the per-file table omitted the ledger; Round 0 was the only review row; the verification audit did not carry the queue id; NFR1's rollback audit-failure case was untested; no final-head CI. | Added `mergeQueueId: null` to the direct-merge assertion and the matrix; updated the ledger to the accepted overage and added it to the table; added this round; carried the queue id on the verification `audit.merge` payload and tests; added the rollback audit-failure test; The final-head pipeline followed in builds #6/#7. | passed at `0ee0b4f1`; merge head `cb4b0b9d`; Jenkins PR-409 #3 SUCCESS |
| 2 | independent reviewer | FR1 claimed every `audit.merge` row had PR/head and “one row only,” but the verification row omits PR/head and is a second row; the integration test faked verification; “targeted 72” was mislabeled; the review record was stale; Plan step 3 and the rollback plan omitted verification. | Narrowed FR1 to the merge row vs verification row, scoped the integration query by `prNumber`, changed the count to **136** (merge 30 + queue 56 + audit 8 + verification 24 + rollback 18), updated Round 1, added this round, and included verification in Plan step 3 and the rollback plan. | passed at `48e4bcbc`; Jenkins PR-416 #4 SUCCESS |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `367d1db8` | Backend 2830; merge/queue 86; integration queue 17; lint 0 errors | FR1/FR2/NFR1 pass: a queued merge persists one `audit.merge` row with `mergeQueueId`, the queue actor, PR/head and merge commit; a direct merge records `null`; the rollback audit producer is unchanged; a failed audit still returns the merge with a warning. No schema/API/frontend/auth change. |
| 2026-12-05 | `0ee0b4f1` | Backend 2831; targeted 136; integration queue 17; lint 0 errors | Review fix: the direct-merge assertion records `mergeQueueId: null`; the post-merge verification `audit.merge` payload also carries the queue id; a failed rollback audit append still reports the rollback with a warning. |
| 2026-12-05 | `8776277c` | Jenkins PR-409 #2 SUCCESS (full head `8776277c`); backend 2831; targeted 136; integration 17; lint 0 errors | Final-head evidence: the review fixes pass the full PR-409 pipeline and the queue/verification/rollback audit cases. |
| 2026-12-05 | `cb4b0b9d` | Jenkins PR-409 #3 SUCCESS (merge head `cb4b0b9d`); backend 2831; targeted 136; integration 17; lint 0 errors | Merged current master (fg-92) into the branch; the full PR-409 pipeline passes on the merge head. |
| 2026-12-05 | merged `99df1f21` | Jenkins PR-409 #6 and #7 SUCCESS (final head `4c1d175c`); backend 2837; targeted 136; integration 17; lint 0 errors | Merged as #409; closes `fg-36` D4 and `fg-41` D5. fg-94 D1 (queue failure/retry audit) remains deferred. |
