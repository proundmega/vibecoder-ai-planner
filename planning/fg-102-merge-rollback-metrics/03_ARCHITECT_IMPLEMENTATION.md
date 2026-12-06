# 03 — Implementation (fg-102)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Add the metrics** — merge/rollback/verification counters, the duration
   histogram and bounded labels — verify: `harnessMetrics.test.js`.
2. **Instrument the merge path** — outcome and duration around the single
   `MergeService` gate — verify: `mergeService.test.js`.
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
| `backend/src/services/PostMergeRollbackService.js` | MODIFY | record requested/in-progress/completed/reopened/failed outcomes |
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | record passed/failed/timeout for the transition winner |
| `backend/src/__tests__/harnessMetrics.test.js` | MODIFY | counters, histogram and label normalization |
| `backend/src/__tests__/mergeService.test.js` | MODIFY | outcome assertions and the metrics-failure case |
| `backend/src/__tests__/postMergeRollbackService.test.js` | MODIFY | requested/failed assertions and the metrics-failure case |
| `backend/src/__tests__/postMergeVerificationService.test.js` | MODIFY | passed/failed assertions and the metrics-failure case |
| `planning/fg-102-merge-rollback-metrics/*` | CREATE | This suite |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-102 |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite |

No DB, API, generated-client, frontend or auth change.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/harnessMetrics.test.js`, `mergeService.test.js` | `records merge, rollback and verification outcomes`; `merges an approved review...`; `reconciles an already-merged review...`; `rolls back and does not audit when the provider merge fails` | `cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/mergeService.test.js --runInBand` |
| FR2 | Backend unit | `harnessMetrics.test.js`, `postMergeRollbackService.test.js` | `records merge, rollback and verification outcomes`; `opens a revert, reopens the ticket, audits and notifies`; `restores the incident to open when the provider refuses` | `cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/postMergeRollbackService.test.js --runInBand` |
| FR3 | Backend unit | `harnessMetrics.test.js`, `postMergeVerificationService.test.js` | `records merge, rollback and verification outcomes`; `records a green verification and audits it`; `opens one incident, notifies and audits a failure` | `cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/postMergeVerificationService.test.js --runInBand` |
| NFR1 | Backend unit | all three service tests | `NFR1 keeps the merge when the metrics append fails`; `NFR1 keeps the rollback when the metrics append fails`; `NFR1 keeps the verification result when the metrics append fails`; the existing audit-failure cases | `cd backend && npx jest src/__tests__/mergeService.test.js src/__tests__/postMergeRollbackService.test.js src/__tests__/postMergeVerificationService.test.js --runInBand` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/harnessMetrics.test.js src/__tests__/mergeService.test.js src/__tests__/postMergeRollbackService.test.js src/__tests__/postMergeVerificationService.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the bounded labels, the three call sites and the best-effort metrics failures. | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `e9d0112e` | Backend 2853; targeted 79; lint 0 errors | FR1–FR3/NFR1 pass: merge outcomes (`merged`/`already_merged`/`failed`) and duration are recorded through the single merge gate; rollback outcomes cover requested/in-progress/completed/reopened/failed; verification records passed/failed/timeout for the transition winner; a metrics failure is logged and never fails the operation; unknown labels normalize to `unknown`. No DB/API/frontend/auth change. |
