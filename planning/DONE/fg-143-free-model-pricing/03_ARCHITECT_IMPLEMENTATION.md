# 03 — Implementation (fg-143)

## Plan

1. Add additive migration 089 and rollback; register after 088 — verify
   migration/registration tests and real-PG apply/rollback.
2. Update pricing tests for the free model and unknown-model fallback — verify
   `HarnessBudgetService` unit tests.
3. Update `.env.example`/`agent/.env.example` current free-model examples and
   add env-docs assertion test plus pilot usage check — verify docs assertion
   test and live usage cost recheck.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/089_free_model_pricing.sql` | CREATE | Zero-price `subq-savant-1.4-free` row with fixed effective date and idempotent insert. |
| `backend/src/migrations/089_free_model_pricing_rollback.sql` | CREATE | Delete only the new model/effective-date row. |
| `backend/src/migrations/apply.js` | MODIFY | Register 089 after 088 in array order. |
| `backend/src/__tests__/freeModelPricingMigration.test.js` | CREATE | FR1/NFR1 registration, SQL contract and rollback-shape coverage. |
| `backend/src/__tests__/harnessBudgetService.test.js` | MODIFY | FR2/NFR2 zero price for new model and default fallback for unknown model. |
| `.env.example`, `agent/.env.example` | MODIFY | FR3 current free model examples; no stale active default. |
| `backend/src/__tests__/freeModelPricingDocs.test.js` | CREATE | FR3 env-example assertions: new free model present, no active retired default, historical migration/test fixtures excluded. |
| `backend/src/__tests__/integration/harnessBudgetMigration.test.js` | MODIFY | Real-PG 089 apply/rollback retention checks. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + integration | `backend/src/__tests__/freeModelPricingMigration.test.js`, `backend/src/__tests__/integration/harnessBudgetMigration.test.js` | 089 registered after 088; zero row inserted; idempotent; rollback removes only new row | `cd backend && npm test -- freeModelPricingMigration.test.js` + `cd backend && npm run test:integration -- harnessBudgetMigration` |
| FR2 | Backend unit | `backend/src/__tests__/harnessBudgetService.test.js` | `subq-savant-1.4-free` prices at zero; unknown model still uses default fallback | `cd backend && npm test -- harnessBudgetService.test.js` |
| FR3 | Docs/config | `backend/src/__tests__/freeModelPricingDocs.test.js` | `.env.example` and `agent/.env.example` reference `subq-savant-1.4-free`; no active default selects `beam-free` | `cd backend && npm test -- freeModelPricingDocs.test.js` |
| NFR1 | Backend unit + integration | `backend/src/__tests__/freeModelPricingMigration.test.js`, `backend/src/__tests__/integration/harnessBudgetMigration.test.js` | Apply/re-apply/rollback preserves historical rows/tables | `cd backend && npm test -- freeModelPricingMigration.test.js` + `cd backend && npm run test:integration -- harnessBudgetMigration` |
| NFR2 | Backend unit | `backend/src/__tests__/harnessBudgetService.test.js` | No hard-coded free model in pricing logic; fallback unchanged | `cd backend && npm test -- harnessBudgetService.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | 4 blocking: runbook path conflicts, dependency graph gaps, verification matrix gaps, fg-148 FR4 concrete target | Resolved in `649d28d9` and `49512d72`: concrete docs assertion test, dependency graph aligned, runbook paths moved to DONE and fg-145 dependencies added | Re-reviewed and merged |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `b671e602` | Migration 089/rollback unit + real-PG checks passed; free-model pricing and unknown-model fallback tests passed; env docs assertion test passed; backend `npm test` 237 suites / 3360 tests, lint, planning checks | PR #586 in review; tests passed |
| 2026-12-30 | `077b515b` | Merge evidence: PR #586 merged as `077b515b`; existing verification evidence above retained; no new test run recorded | Merged (PR #586); suite moved to `DONE/` and index labels reconciled |
