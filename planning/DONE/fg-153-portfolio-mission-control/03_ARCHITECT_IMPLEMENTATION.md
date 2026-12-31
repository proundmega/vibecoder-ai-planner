# 03 — Implementation (fg-153)

## Plan

1. Add `PortfolioService` visibility/aggregation and attention feed queries;
   add controller/routes and route/service tests — verify
   `portfolioService.test.js`, `portfolioRoutes.test.js`.
2. Add typed frontend client and Mission Control components into Dashboard;
   implement action reuse, filters, polling lifecycle and tests — verify
   `portfolioMissionControl.test.ts`, `dashboardPortfolio.test.js`.
3. Run API contract, full backend/frontend suites, lint/typecheck/build,
   planning checks and a live disposable multi-project UI smoke; record
   evidence/rollback.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/PortfolioService.js` | CREATE | Visible-project overview and canonical attention feed aggregation. |
| `backend/src/controllers/portfolioController.js`, `backend/src/api/portfolio.js` | CREATE | Authenticated `/api/v1/portfolio/overview` and `/attention` routes. |
| `backend/src/api/v1/index.js` | MODIFY | Mount portfolio router before generic project routes if needed. |
| `backend/src/__tests__/portfolioService.test.js`, `portfolioRoutes.test.js` | CREATE | Visibility, aggregation, feed ordering/filtering, secret-free payloads. |
| `frontend/src/api/portfolio.ts` | CREATE | Typed overview/attention client wrappers. |
| `frontend/src/components/PortfolioProjectCard.vue`, `PortfolioAttentionInbox.vue` | CREATE | Health cards and unified action inbox. |
| `frontend/src/views/Dashboard.vue` | MODIFY | Mission Control composition using existing action APIs and polling lifecycle. |
| `frontend/src/__tests__/portfolioMissionControl.test.ts`, `dashboardPortfolio.test.js` | CREATE | UI cards/feed/actions/errors/polling and compatibility coverage. |
| `frontend/src/__tests__/portfolioApi.test.ts` | CREATE | Typed client query encoding for overview and attention filters. |
| `frontend/src/__tests__/templateRefAccess.test.ts` | MODIFY | Mock portfolio/approval/question APIs for Dashboard compatibility in existing template-ref test. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/index.ts`, `frontend/src/api/generated/services/PortfolioService.ts`, `frontend/src/api/generated/services/GitService.ts` | MODIFY | Regenerated OpenAPI and frontend client artifacts (including existing reviewGate doc sync). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + route | `backend/src/__tests__/portfolioService.test.js`, `backend/src/__tests__/portfolioRoutes.test.js` | Visible-project scoping, health metrics, token-free bounded payload | `cd backend && npm test -- portfolioService.test.js portfolioRoutes.test.js` |
| FR2 | Backend unit + route | `backend/src/__tests__/portfolioService.test.js`, `backend/src/__tests__/portfolioRoutes.test.js` | Each attention source, severity ordering, filters, dedupe/idempotent reads, cross-project denial | `cd backend && npm test -- portfolioService.test.js portfolioRoutes.test.js` |
| FR3 | Frontend unit | `frontend/src/__tests__/portfolioMissionControl.test.ts`, `frontend/src/__tests__/dashboardPortfolio.test.js` | Cards/feed render, filters, quick action payloads, errors/empty/loading, permission-hidden actions | `cd frontend && npm test -- --run portfolioMissionControl.test.ts dashboardPortfolio.test.js` |
| FR4 | Backend + Frontend | `backend/src/__tests__/portfolioService.test.js`, `frontend/src/__tests__/dashboardPortfolio.test.js` | Health fields/deep links, spend/budget/autonomy/CI/queue metrics, missing data fallbacks | `cd backend && npm test -- portfolioService.test.js` `cd frontend && npm test -- --run dashboardPortfolio.test.js` |
| NFR1 | Backend + Frontend | `backend/src/__tests__/portfolioService.test.js`, `backend/src/__tests__/portfolioRoutes.test.js`, `frontend/src/__tests__/portfolioMissionControl.test.ts`, `frontend/src/__tests__/dashboardPortfolio.test.js` | Forged project filter, member/owner/super-admin isolation, sentinel secrets absent from payload/DOM | `cd backend && npm test -- portfolioService.test.js portfolioRoutes.test.js` `cd frontend && npm test -- --run portfolioMissionControl.test.ts dashboardPortfolio.test.js` |
| NFR2 | Backend + Frontend | `backend/src/__tests__/portfolioService.test.js`, `frontend/src/__tests__/portfolioMissionControl.test.ts` | Query bounds/pagination, no unbounded fan-out, visibility-aware single-flight polling | `cd backend && npm test -- portfolioService.test.js` `cd frontend && npm test -- --run portfolioMissionControl.test.ts` |
| NFR3 | Full suites + contract | `backend/src/__tests__/portfolioRoutes.test.js`, `backend/src/__tests__/portfolioService.test.js`, `frontend/src/__tests__/api-contract.test.ts` | Existing routes preserved, contract passes, full suites/lint/typecheck/build pass | `bash scripts/verify-local.sh` `cd frontend && npm test -- --run api-contract.test.ts` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent implementation review | 3 blocking: budget alerts missed projects using the default daily cap; portfolio autonomy state omitted env/harness kill switches and stage-gated canary readiness; attention feed omitted stale active merge-queue rows and required-check/gate failures | Fixed in `987b2480`: attention derives the effective default daily cap (explicit 0 disabled); overview/attention include env, autonomy DB and harness kill-switch sources plus stage-aware canary readiness/alerting; merge queue emits stale active entries and `check_failure` from gate/required-CI check evidence with regression tests and route filter coverage | Re-reviewed: no blocking findings |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-18 | `987b2480` | `bash scripts/verify-local.sh` passed: backend 246 suites / 3439 tests with coverage, frontend 85 files / 818 tests with coverage, lint/typecheck/build, API contract, generated artifacts, planning checks, agent 1622 tests; `node planning/verify-matrix.js --suite fg-153 --timeout 900` 7/7 passed; local pilot PostgreSQL overview/attention SQL smoke passed | Implementation PR #603 in review; full local verification and matrix passed after review fixes |
| 2026-12-30 | `7a7d335c` | Merge evidence: PR #603 merged as `7a7d335c`; existing verification evidence above retained; no new test run recorded | Merged (PR #603); suite moved to `DONE/` and index labels reconciled |
