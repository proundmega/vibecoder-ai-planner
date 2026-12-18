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
| `backend/src/__tests__/integration/harnessRuns.test.js` | MODIFY | Real-PG check that reconcile/finish backfills branch while preserving PR/head evidence. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/harnessRunService.test.js` | Finish/reconcile backfills blank branch; preserves existing branch; idempotent | `cd backend && npm test -- harnessRunService.test.js` |
| FR2 | Backend unit + integration | `backend/src/__tests__/harnessRunService.test.js`, `backend/src/__tests__/integration/harnessRuns.test.js` | Exact ticket predicate, no cross-ticket update, PR/head evidence untouched | `cd backend && npm test -- harnessRunService.test.js` + `cd backend && npm run test:integration -- harnessRuns` |
| NFR1 | Backend regression | `backend/src/__tests__/harnessRunService.test.js`, `backend/src/__tests__/integration/fixQueue.integration.test.js` | No migration/API change; existing finish/reconcile/reaper behavior passes | `cd backend && npm test -- harnessRunService.test.js` + `cd backend && npm run test:integration -- fixQueue` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | pending | pending planning review | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
