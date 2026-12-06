# 03 — Implementation (fg-102)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Add the metrics** — merge/rollback/verification counters, the duration
   histogram and closed outcome/provider allowlists — verify:
   `harnessMetrics.test.js`.
2. **Instrument the merge paths** — outcome/duration around the `MergeService`
   gate, plus count-only queue `merged`/`retry`/`failed` in a separate metric —
   verify: `mergeService.test.js`, `mergeQueueService.test.js`.
3. **Instrument rollback and verification** — terminal outcomes without
   changing behavior — verify: `postMergeRollbackService.test.js`,
   `postMergeVerificationService.test.js`.
4. **Verify best-effort behavior** — a metrics failure keeps the operation —
   verify: the NFR1 tests in all three services.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/HarnessMetrics.js` | MODIFY | outcome counters, merge-duration histogram, bounded labels and record methods |
| `backend/src/services/MergeService.js` | MODIFY | record `merged`/`already_merged`/`failed` plus duration |
| `backend/src/services/MergeQueueService.js` | MODIFY | record queue `retry`/`failed`/reconciled-`merged` outcomes |
| `backend/src/services/PostMergeRollbackService.js` | MODIFY | record requested/in-progress/completed/reopened/failed outcomes |
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | record passed/failed/timeout for the transition winner |
| `backend/src/__tests__/harnessMetrics.test.js` | MODIFY | counters, histogram and label normalization |
| `backend/src/__tests__/mergeService.test.js` | MODIFY | outcome/duration assertions, connect failure and the metrics-failure case |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | queue retry/failed/reconciled-merged assertions |
| `backend/src/__tests__/postMergeRollbackService.test.js` | MODIFY | requested/failed assertions and the metrics-failure case |
| `backend/src/__tests__/postMergeVerificationService.test.js` | MODIFY | passed/failed assertions and the metrics-failure case |
| `planning/fg-102-merge-rollback-metrics/*` | CREATE | This suite (moved to `DONE/` on closeout) |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-102 |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite |
| `planning/THREE_WORKER_PLANS.md` | MODIFY | Record the accepted overage |

No DB, API, generated-client, frontend or auth change.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `harnessMetrics.test.js`, `mergeService.test.js`, `mergeQueueService.test.js` | `records merge, rollback and verification outcomes`; merged/already-merged/failed merge cases; `FR1 requeues a retryable failure with backoff`; `FR1 stops retrying at the configured cap`; `records a merged attempt without merging an already-done ticket` | `cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/mergeService.test.js src/__tests__/mergeQueueService.test.js --runInBand` |
| FR2 | Backend unit | `harnessMetrics.test.js`, `postMergeRollbackService.test.js` | `records merge, rollback and verification outcomes`; requested (`opens a revert...`), already-requested, in-progress, already-completed, completed, reopened and failed cases | `cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/postMergeRollbackService.test.js --runInBand` |
| FR3 | Backend unit | `harnessMetrics.test.js`, `postMergeVerificationService.test.js` | `records merge, rollback and verification outcomes`; passed, failed, both timeout cases and the replay/loser case with no metric | `cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/postMergeVerificationService.test.js --runInBand` |
| NFR1 | Backend unit | all three service tests + `harnessMetrics.test.js` | the three metrics-failure cases; `mystery`/`bitbucket` (merge) and `bogus`/`bitbucket` (queue) normalize to `unknown`; the existing audit-failure cases | `cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/mergeService.test.js src/__tests__/mergeQueueService.test.js src/__tests__/postMergeRollbackService.test.js src/__tests__/postMergeVerificationService.test.js --runInBand` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/mergeService.test.js src/__tests__/mergeQueueService.test.js src/__tests__/postMergeRollbackService.test.js src/__tests__/postMergeVerificationService.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the bounded labels, the three call sites and the best-effort metrics failures. | — | — |
| 1 | independent reviewer | Queued preflight/retry/reconcile outcomes were missing; label allowlists and unknown normalization were unimplemented; rollback/verification outcome assertions and duration/winner coverage were incomplete; the review record and evidence were stale. | Instrumented `MergeQueueService` (retry/failed/reconciled-merged), added closed outcome/provider allowlists with an unknown test, asserted every rollback outcome plus an already-completed case, added timeout/loser verification assertions and duration/connect-failure coverage, and aligned the record, matrix and overage row. | passed at `ab30dad8`; final head `e3650f63`; Jenkins PR-428 #5 SUCCESS |
| 2 | independent reviewer | Queue outcomes could double-count or mislabel a MergeService failure, queue outcomes had no duration while FR1 claimed one, and the final-head counts/CI were stale. | Split queue attempts into the separate count-only `harness_merge_queue_outcomes_total`; `MergeService` remains the only outcome+duration source for the gate. Added combined tests proving one gate failure plus one queue outcome, narrowed the duration claim, added the `e3650f63` Results row (backend 2862), and updated Round 1 to #5. | Review fix passed at `ca725582`; re-verified at content head `b2ae1369` (backend 2867); final head in PR-428 #12/#13 checks |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `e9d0112e` | Backend 2853; targeted 79; lint 0 errors | FR1–FR3/NFR1 pass: merge outcomes (`merged`/`already_merged`/`failed`) and duration are recorded through the single merge gate; rollback outcomes cover requested/in-progress/completed/reopened/failed; verification records passed/failed/timeout for the transition winner; a metrics failure is logged and never fails the operation; unknown labels normalize to `unknown`. No DB/API/frontend/auth change. |
| 2026-12-05 | `ab30dad8` | Backend 2855; targeted 137; lint 0 errors | Review fix: queue retry/failed and reconciled-merged outcomes are recorded; all rollback outcomes and the verification timeout/winner cases are asserted; `mystery`/`bitbucket` normalize to `unknown`; duration and connect-failure edges covered. No DB/API/frontend/auth change. |
| 2026-12-05 | `e3650f63` | Backend 2862; targeted 137; Jenkins PR-428 #5 SUCCESS (docs head) | Final-head evidence before the queue-layer split; full backend at the docs head. |
| 2026-12-05 | `ca725582` | Backend 2862; targeted 137; lint 0 errors | Review fix: queue outcomes now live in a separate count-only metric; combined tests prove one merge-gate failure plus one queue outcome; duration is documented as MergeService-only. |
| 2026-12-05 | `19a250bb` | Jenkins PR-428 #6 SUCCESS (content head); backend 2865; targeted 137; lint 0 errors | Merged current master into the queue-split branch; the full backend and targeted suites pass on the content head. |
| 2026-12-05 | `13895a98` | Jenkins PR-428 #10 SUCCESS (final head); backend 2865; targeted 137 | Final merge of current master; the full PR-428 pipeline passes. |
| 2026-12-06 | `b2ae1369` | Backend 2867; targeted 137; lint 0 errors | Merged the current master again; the full backend and targeted suites pass at the content merge head. |
| 2026-12-06 | merged `059f8699` | Jenkins PR-428 #12/#13 SUCCESS (final head `2bd7e536`); backend 2867; targeted 137; lint 0 errors | Merged as #428; closes `fg-36` D3. fg-102 D1 (dashboards/alerts) remains deferred. |
