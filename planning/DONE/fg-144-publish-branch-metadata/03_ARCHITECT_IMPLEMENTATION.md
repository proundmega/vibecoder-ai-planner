# 03 — Implementation (fg-144)

## Plan

1. Extend the guarded finish/reconcile ticket update to backfill
   `tickets.branch_name` from the run branch when blank and publish evidence
   exists — verify: focused harness service unit tests.
2. Add regression coverage for blank/existing/foreign/idempotent cases and run
   nearby harness/reaper/fix suites — verify: backend tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/HarnessRunService.js` | MODIFY | Backfill ticket branch from run branch in guarded publish/finish/reconcile updates without overwriting non-blank values. |
| `backend/src/__tests__/harnessRunService.test.js` | MODIFY | FR1/FR2/NFR1 branch backfill, existing branch preservation, foreign ticket and idempotency tests. |
| `backend/src/__tests__/integration/harnessRuns.test.js` | MODIFY | Real-PG checks that finish/reconcile backfill blank branches for build and fix runs while preserving existing branches, PR/head/reviewed evidence, status and done-ticket guards. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/harnessRunService.test.js` | Finish/reconcile backfills blank branch; preserves existing branch; idempotent | `cd backend && npm test -- harnessRunService.test.js` |
| FR2 | Backend unit + integration | `backend/src/__tests__/harnessRunService.test.js`, `backend/src/__tests__/integration/harnessRuns.test.js` | Exact ticket predicate, no cross-ticket update, PR/head evidence untouched; real-PG fix-run finish/reconcile backfill and done-ticket guard | `cd backend && npm test -- harnessRunService.test.js` + `cd backend && npm run test:integration -- harnessRuns` |
| NFR1 | Backend regression | `backend/src/__tests__/harnessRunService.test.js`, `backend/src/__tests__/integration/fixQueue.integration.test.js` | No migration/API change; existing finish/reconcile/reaper behavior passes | `cd backend && npm test -- harnessRunService.test.js` + `cd backend && npm run test:integration -- fixQueue` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | 4 blocking: runbook path conflicts, dependency graph gaps, verification matrix gaps, fg-148 FR4 concrete target | Resolved in `649d28d9` and `49512d72`: dependency/index/matrix fixes and concrete test paths updated | Re-reviewed and merged |
| 1 | Independent review (PR #588) | 1 blocking: fix-run branch backfill path lacked real-PG test coverage; non-blocking finish backfill missed `t.status <> 'done'` guard | Fixed in `7a972815`: added real-PG fix-run finish/reconcile tests for blank, existing, no-evidence and status/evidence preservation plus done-ticket finish test; added done guard to finish CTE | Merged in PR #588 (`677ad295`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `bbd998ae` | Unit SQL-shape tests plus real-PG finish/reconcile branch backfill, preservation, no-evidence, idempotency and foreign-ticket tests passed; full backend `npm test` 239 suites / 3373 tests; real-PG `harnessRuns` 57 tests and `fixQueue*` 28 tests; lint 0 errors | PR #588 in review; tests passed |
| 2026-12-17 | `46f88425` | Extended branch backfill to fix-purpose runs on finish/reconcile while preserving existing adoption guards; `harnessRunService.test.js` 81 tests and real-PG `harnessRuns` 57 tests passed; lint 0 errors | PR #588 updated; re-review pending |
| 2026-12-17 | `7a972815` | Added real-PG fix-run finish/reconcile blank-branch, existing-branch, status/evidence preservation and no-evidence tests plus done-ticket finish guard; backend `npm test` 239 suites / 3373 tests; real-PG `harnessRuns` 61 tests; lint 0 errors | PR #588 updated; re-review pending |
| 2026-12-30 | `677ad295` | Merge evidence: PR #588 merged as `677ad295`; existing verification evidence above retained; no new test run recorded | Merged (PR #588); suite moved to `DONE/` and index labels reconciled |
