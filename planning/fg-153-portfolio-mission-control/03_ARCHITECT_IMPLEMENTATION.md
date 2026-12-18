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
| 0 | Independent implementation review | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
