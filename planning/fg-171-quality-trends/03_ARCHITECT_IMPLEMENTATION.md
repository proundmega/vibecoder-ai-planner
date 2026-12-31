# 03 — Implementation (fg-171)

## Plan

1. **Backend read-only aggregation** — add bounded `QualityTrendsService`,
   validator, route and mounting; parse stored eval/calibration/judge/QA data
   with missing-table fallback and redaction — verify: targeted Jest tests.
2. **Frontend view/client/route** — add typed `qualityTrends.ts`, Quality
   Trends view with project/window filters and explicit states, routes/nav/quick
   link, validator contract — verify: targeted Vitest tests + typecheck/build.
3. **Contracts and verification** — regenerate OpenAPI spec/client, run
   planning matrix and full `scripts/verify-local.sh` — verify: generated API
   check, planning checks, full local suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/QualityTrendsService.js` | CREATE | Bounded project-scoped read aggregation over existing eval_runs/harness_runs/qa_verifications with safe missing-table handling, strict calibration metadata extraction, judge outcome parsing and redaction. |
| `backend/src/validators/quality.js` | CREATE | Joi query schema for window/limit/profileId bounds. |
| `backend/src/api/quality.js` | CREATE | JWT operator route `GET /projects/:projectId/quality/trends` with DASHBOARD_READ + project membership/super_admin auth and OpenAPI JSDoc. |
| `backend/src/api/v1/index.js` | MODIFY | Mount quality router under `/projects` before generic projects router. |
| `backend/src/__tests__/qualityTrendsService.test.js` | CREATE | FR1–FR4/NFR1–NFR3 service aggregation, bounds, missing-table, empty, redaction and calibration extraction tests. |
| `backend/src/__tests__/qualityRoutes.test.js` | CREATE | FR1/NFR1/NFR2 route contract, auth/scoping, query bounds and super_admin tests. |
| `frontend/src/api/qualityTrends.ts` | CREATE | Typed quality trends client plus existing eval run report detail wrapper. |
| `frontend/src/views/QualityTrends.vue` | CREATE | Quality Trends / Evaluations view with project/window filters, cards/tables/report detail, explicit states, auth gating and client-side sanitization. |
| `frontend/src/router/index.ts` | MODIFY | Add `/quality` and project child `quality` routes behind auth + `DASHBOARD_READ`. |
| `frontend/src/App.vue` | MODIFY | Add Quality nav link gated by `DASHBOARD_READ`. |
| `frontend/src/views/ProjectDetail.vue` | MODIFY | Add Quality Trends project quick link and child-route tab mapping. |
| `frontend/src/api/validator.ts` | MODIFY | Add `QualityTrends` response schema/validator and nullable-object validation support. |
| `frontend/src/__tests__/api-contract.test.ts` | MODIFY | Add QualityTrends contract accept/reject tests. |
| `frontend/src/__tests__/qualityTrendsView.test.ts` | CREATE | FR5/FR6 frontend rendering, empty/null/missing states, filters, auth visibility, report detail, error/retry and sanitization tests. |
| `frontend/src/__tests__/qualityTrendsApi.test.ts` | CREATE | Typed client query/endpoint tests. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated OpenAPI spec for quality trends route. |
| `frontend/src/api/generated/services/EvalService.ts` | MODIFY | Regenerated client method for quality trends route. |
| `planning/fg-171-quality-trends/**` | CREATE | Full planning suite (requirements, design, matrix, results, deferred register). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-171 index rows matching suite status. |

## Dependencies

- Existing eval storage/report API (fg-37), harness run error persistence (fg-41/fg-161), QA verification table/API (fg-159), app auth/project routing patterns.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | backend unit | `backend/src/__tests__/qualityTrendsService.test.js`, `backend/src/__tests__/qualityRoutes.test.js` | aggregates all four sections; missing tables/empty data return null/empty; route returns data | `cd backend && npm test -- qualityTrendsService.test.js qualityRoutes.test.js` |
| FR2 | backend unit + frontend unit | `backend/src/__tests__/qualityTrendsService.test.js`, `frontend/src/__tests__/qualityTrendsView.test.ts` | calibration metadata extraction/empty state; eval cards/table and existing `/eval/runs/:id` report detail | `cd backend && npm test -- qualityTrendsService.test.js` |
| FR3 | backend unit + frontend unit | `backend/src/__tests__/qualityTrendsService.test.js`, `frontend/src/__tests__/qualityTrendsView.test.ts` | incomplete/failed classification, reasons bounds, null complete/score, judge empty/not-instrumented states | `cd backend && npm test -- qualityTrendsService.test.js` |
| FR4 | backend unit | `backend/src/__tests__/qualityTrendsService.test.js` | QA counts/rates by profile/ticket/day, profileId filters/validation, missing/empty safety | `cd backend && npm test -- qualityTrendsService.test.js` |
| FR5 | frontend unit | `frontend/src/__tests__/qualityTrendsView.test.ts`, `frontend/src/__tests__/qualityTrendsApi.test.ts` | renders all sections, filters reload, error/retry, report detail, auth forbidden/super_admin, client URLs | `cd frontend && npx vitest run src/__tests__/qualityTrendsView.test.ts src/__tests__/qualityTrendsApi.test.ts` |
| FR6 | backend + frontend unit | `backend/src/__tests__/qualityTrendsService.test.js`, `frontend/src/__tests__/qualityTrendsView.test.ts` | sentinel secrets redacted in service payload and DOM; no raw JSON dump/unknown fields | `cd backend && npm test -- qualityTrendsService.test.js` |
| NFR1 | backend + frontend contract | `backend/src/api/openapi-generated.json`, `frontend/src/api/validator.ts`, `frontend/src/__tests__/api-contract.test.ts`, `frontend/src/__tests__/qualityTrendsApi.test.ts` | generated artifacts up to date; QualityTrends validator accepts/rejects shapes | `cd frontend && npx vitest run src/__tests__/api-contract.test.ts src/__tests__/qualityTrendsApi.test.ts` |
| NFR2 | backend route unit | `backend/src/__tests__/qualityRoutes.test.js`, `backend/src/__tests__/qualityTrendsService.test.js` | member allowed, non-member 403, missing 404, DASHBOARD_READ denial, agent rejected, super_admin bypass; project_id params bound | `cd backend && npm test -- qualityRoutes.test.js qualityTrendsService.test.js` |
| NFR3 | backend unit | `backend/src/__tests__/qualityTrendsService.test.js`, `backend/src/__tests__/qualityRoutes.test.js` | date range/limit/profile validation bounds; missing-table-only fallback; caps exercised | `cd backend && npm test -- qualityTrendsService.test.js qualityRoutes.test.js` |
| NFR4 | backend unit + full local | `backend/src/__tests__/qualityTrendsService.test.js`, `scripts/verify-local.sh`, `planning/verify-matrix.js` | NFR4 response omits raw metadata/model-call side channels; full backend/frontend/planning/generated checks pass | `bash scripts/verify-local.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-review | none | Targeted backend/frontend tests, OpenAPI/client regeneration and matrix added; PR #660 opened for independent review | pending independent reviewer |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `e2faeb78` (PR #660) | `bash scripts/verify-local.sh`: backend 295 suites / 3936 tests; backend coverage 80.97% stmts / 69.93% branch / 83.53% funcs / 83.28% lines; frontend 96 files / 919 tests; frontend coverage 92.57/78.35/77.27/92.57; API contract 46; agent 1773 tests (10 skipped); generated API and planning checks pass | Passed local verification gate; `verify-matrix --suite fg-171` executed after docs/index sync |
