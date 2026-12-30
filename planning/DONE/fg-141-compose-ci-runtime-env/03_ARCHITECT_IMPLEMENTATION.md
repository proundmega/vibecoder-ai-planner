# 03 — Implementation (fg-141)

## Plan

1. Add CI environment variables and manager `ENCRYPTION_KEY` entries to
   `docker-compose.yml` — verify: Compose environment contract test.
2. Document all variables and disabled defaults in `.env.example` and the CI
   runbook — verify: docs/list test and generated config review.
3. Verify manager reconcile decrypts a stored Jenkins config in a real stack or
   targeted integration test — verify: manager reconcile test + `docker compose config`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `docker-compose.yml` | MODIFY | Forward CI env/defaults to `api` and `manager`; add `ENCRYPTION_KEY` interpolation to `manager`. |
| `.env.example` | MODIFY | Document CI integration variables with disabled defaults and private-host opt-in warning. |
| `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Remove dependency on an external override file; document Compose variables. |
| `backend/src/__tests__/composeCiConfig.test.js` | CREATE | FR1/FR2/NFR1/NFR2 Compose environment/default/interpolation contract tests. |
| `backend/src/manager/index.js` | MODIFY | Honor per-job intervals so `ci_build_reconcile` runs on `CI_RECONCILE_INTERVAL_SECONDS` while other jobs use `MANAGER_JOB_INTERVAL_MS`; ticker uses shortest cadence. |
| `backend/src/manager/jobs/index.js` | MODIFY | Register `ci_build_reconcile` with its interval provider. |
| `backend/src/manager/jobs/ciBuildReconcile.js` | MODIFY | Expose `intervalMs()` from `CI_RECONCILE_INTERVAL_SECONDS` with the service interval fallback. |
| `backend/src/__tests__/managerJobs.test.js` | MODIFY | FR1 scheduling/due and invalid-value fallback tests for the manager CI reconcile job. |
| `backend/src/__tests__/integration/ciJenkins.integration.test.js` | MODIFY | FR2 manager reconciler sweep decrypts a stored Jenkins token with the configured `ENCRYPTION_KEY` and reconciles a queued build. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend/config | `backend/src/__tests__/composeCiConfig.test.js`, `backend/src/__tests__/managerJobs.test.js` | Compose exposes all CI vars to API and manager with disabled defaults; manager schedules `ci_build_reconcile` on `CI_RECONCILE_INTERVAL_SECONDS` | `cd backend && npm test -- composeCiConfig.test.js managerJobs.test.js` |
| FR2 | Backend/config + integration | `backend/src/__tests__/composeCiConfig.test.js`, `backend/src/__tests__/integration/ciJenkins.integration.test.js` | Manager receives `ENCRYPTION_KEY`; manager reconciler sweep decrypts stored Jenkins credentials and reconciles a queued build | `cd backend && npm test -- composeCiConfig.test.js` + `cd backend && npm run test:integration -- ciJenkins` |
| FR3 | Docs/review | `backend/src/__tests__/composeCiConfig.test.js` | Every Compose CI variable documented in `.env.example`/runbook with no literal secret | `cd backend && npm test -- composeCiConfig.test.js` |
| NFR1 | Backend/config | `backend/src/__tests__/composeCiConfig.test.js` | Compose/doc scan rejects literal secrets and confirms interpolation | `cd backend && npm test -- composeCiConfig.test.js` |
| NFR2 | Backend | `backend/src/__tests__/ciBuildReconciler.test.js`, compose contract test | Disabled defaults keep CI idle | `cd backend && npm test -- composeCiConfig.test.js ciBuildReconciler.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review (PR #584) | 4 blocking: runbook path conflicts, dependency graph gaps, verification matrix gaps, fg-148 FR4 concrete target | Resolved in `649d28d9` and `49512d72`: moved runbook references to DONE path and added fg-145 dependencies, aligned dependency graph, added concrete docs/reconcile/integration matrix entries, targeted fixture writer | Re-reviewed and merged |
| 1 | Independent review (PR #585) | 1 blocking: `CI_RECONCILE_INTERVAL_SECONDS` was documented/wired as manager reconcile interval but the manager scheduler only ran on `MANAGER_JOB_INTERVAL_MS`. | Fixed: manager scheduler honors per-job intervals for `ci_build_reconcile`, ticker uses shortest cadence and other jobs remain on `MANAGER_JOB_INTERVAL_MS`; added scheduling/fallback tests in `managerJobs.test.js`. | Merged in PR #585 (`d49f7ccb`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `6e017b6e` | Compose CI env/defaults/interpolation tests, disabled CI reconciler tests, real-PG manager reconcile decryption test, backend `npm test` 236 suites / 3360 tests, lint, planning checks | PR #585 in review; tests passed |
| 2026-12-17 | `df7dd963` | Manager per-job interval scheduling + fallback tests in `managerJobs.test.js`; backend `npm test` 236 suites / 3362 tests, lint 0 errors, planning/claim checks clean | PR #585 review fix pushed; re-review pending |
| 2026-12-30 | `d49f7ccb` | Merge evidence: PR #585 merged as `d49f7ccb`; existing verification evidence above retained; no new test run recorded | Merged (PR #585); suite moved to `DONE/` and index labels reconciled |
