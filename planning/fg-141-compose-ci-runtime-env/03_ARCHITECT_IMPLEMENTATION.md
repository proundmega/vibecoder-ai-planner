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
| `backend/src/__tests__/dockerComposeCiConfig.test.js` | CREATE | FR1/FR2/NFR1/NFR2 Compose environment/default/interpolation contract tests. |
| `backend/src/__tests__/integration/ciJenkins.integration.test.js` | MODIFY | FR2 manager reconciler sweep decrypts a stored Jenkins token with the configured `ENCRYPTION_KEY` and reconciles a queued build. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend/config | `backend/src/__tests__/dockerComposeCiConfig.test.js` | Compose exposes all CI vars to API and manager with disabled defaults | `cd backend && npm test -- dockerComposeCiConfig.test.js` |
| FR2 | Backend/config + integration | `backend/src/__tests__/dockerComposeCiConfig.test.js`, `backend/src/__tests__/integration/ciJenkins.integration.test.js` | Manager receives `ENCRYPTION_KEY`; manager reconciler sweep decrypts stored Jenkins credentials and reconciles a queued build | `cd backend && npm test -- dockerComposeCiConfig.test.js` + `cd backend && npm run test:integration -- ciJenkins` |
| FR3 | Docs/review | `backend/src/__tests__/dockerComposeCiConfig.test.js` | Every Compose CI variable documented in `.env.example`/runbook with no literal secret | `cd backend && npm test -- dockerComposeCiConfig.test.js` |
| NFR1 | Backend/config | `backend/src/__tests__/dockerComposeCiConfig.test.js` | Compose/doc scan rejects literal secrets and confirms interpolation | `cd backend && npm test -- dockerComposeCiConfig.test.js` |
| NFR2 | Backend | `backend/src/__tests__/ciBuildReconciler.test.js`, compose contract test | Disabled defaults keep CI idle | `cd backend && npm test -- dockerComposeCiConfig.test.js ciBuildReconciler.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | pending | pending planning review | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
