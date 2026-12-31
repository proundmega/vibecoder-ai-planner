# 01 — Requirement (fg-171)

## Problem

fg-37 stores evaluation runs (including optional `kind = 'calibration'` runs)
and exposes project report/trend APIs, fg-161 stores completion-judge failures
only in run errors, and fg-159 stores behavioral QA verdicts in
`qa_verifications`. Operators currently have to inspect PostgreSQL or raw API
payloads to answer basic quality questions: is eval pass rate trending down,
what did reviewer calibration report, why did the completion judge reject a
run, and what are QA pass/partial/fail/error rates by profile, ticket and time.
There is no authenticated UI and no single bounded read endpoint combining
these existing stores without duplicating them.

## Goals

1. Add a read-only, project-scoped quality trend aggregation API over existing
   `eval_runs`, `harness_runs` and `qa_verifications` data and existing eval
   report detail API.
2. Add a Quality Trends / Evaluations view with typed API access, project and
   window filters, explicit loading/error/empty/not-instrumented states, and
   redacted/sanitized rendering without raw JSON dumps or secrets.
3. Keep default model calls, agent behavior and existing contracts unchanged;
   record unavailable judge scoring/category data as null or not instrumented.

## Non-goals

- No new database tables, migrations, background jobs or external calls.
- No new model calls, judge prompt/config changes or issue-category scoring.
- No cross-project/global aggregation in this delivery (see `00` D2).
- No rewrite of fg-37/fg-161 history or their deferred registers.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `eval_runs`, `harness_runs` and `qa_verifications` are the canonical stores; existing rows are sufficient for read-only aggregation. | Would need new schema/migration and backfill. | `backend/src/migrations/087_eval_harness.sql`, `045_harness_runs.sql`, `097_qa_verifications.sql`; service queries only these tables. | validated |
| A2 | Reviewer calibration metrics are available only when stored inside calibration-run metadata; otherwise only calibration run metadata is reported and metrics are null/empty. | Showing false calibration metrics would mislead operators. | `agent/src/main/java/com/vibecode/agent/eval/ReviewerCalibration.java` report shape; `extractCalibrationMetrics` strict unit tests. | validated |
| A3 | Current fg-161 storage records only failed/incomplete judge outcomes in `harness_runs.error`; complete verdicts and scores are not stored. | Fabricated complete/score trends would be untrue. | `HarnessTicketProcessor.runGoalJudgeLoop` failure messages; dashboard returns `complete: null`, null score; D1 deferred. | validated |
| A4 | QA verdict/status enums and optional UUID profile filter match migration 097/API validation; a missing table or empty window is safe. | Endpoint could fail on older deployments. | `QaVerificationService`/migration 097; missing-table and empty tests. | validated |
| A5 | Quality trends are project-scoped only; super_admin can read any project by id, no global data is exposed. | Global scope would need a separate authorization contract. | Route membership/super_admin checks and project-scoped tests; D2 deferred. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GET /api/v1/projects/:projectId/quality/trends` returns bounded read-only evaluation, calibration, judge and QA quality trends over a time window and pagination limit, tolerating missing tables/empty data and never fabricating scores. | Service/route tests cover aggregation, missing-table/empty payloads (null/empty), defaults and bounds; response has `{ success, data }` with all four sections. |
| FR2 | Evaluation report/trend data reuses existing eval storage/report API and surfaces `kind = 'calibration'` runs plus structured stored calibration metadata without duplicating storage. | Tests render eval cards/table and fetch existing `/eval/runs/:id` report detail; calibration metrics extract only strictly valid stored values and show empty state otherwise. |
| FR3 | Completion-judge section derives observed incomplete/failed outcomes, phase counts and bounded missing/failure reasons from existing stored data; complete verdict and numeric score are null/not recorded unless truly present, with no new model calls. | Tests prove incomplete/failed classification, reason redaction/bounds, null complete/score, empty/not-instrumented states and no agent/model changes. |
| FR4 | QA section reports total/status/verdict counts, pass/partial/fail/error rates (null on empty denominator) and breakdowns by profile, ticket and day from `qa_verifications`; optional project-scoped `profileId` filter is validated and applied. | Tests cover rate math, by-profile/by-ticket/trend aggregation, UUID filter propagation/rejection, missing-table/empty safety. |
| FR5 | Frontend adds a Quality Trends / Evaluations view route (`/quality` and `/projects/:id/quality`), nav link and project quick link using the typed API client with project/window filters and explicit loading/error/empty/not-instrumented states; shows no raw JSON dump and respects auth visibility. | Vitest tests cover rendering all sections, empty/null/missing states, filters/reload, error/retry, report detail, forbidden state and super_admin visibility. |
| FR6 | Backend payloads and frontend rendering are bounded, redacted/sanitized and token-free; secret-shaped labels/reasons never appear in API JSON or DOM. | Backend sentinel tests over labels/errors/metadata; frontend sentinel DOM test plus pattern sanitization helper. |
| NFR1 | API changes stay additive; OpenAPI spec/generated client and frontend response validator/contract test are updated and consistent. | `npm run generate:spec`, `npm run generate:api`, `check-generated-api.sh`, validator contract tests pass. |
| NFR2 | Reads require operator JWT (`super_admin`/`project_admin`/`member`) with `DASHBOARD_READ` and project membership (super_admin bypass); agent keys are rejected; project existence is checked; every data query filters the path project id. | Route/service tests cover member, non-member 403, missing 404, denied permission, agent 401, super_admin, and project-id binding in query params. |
| NFR3 | Date range is bounded to 366 days, limits to 1–100, queries are aggregated/bounded with caps on rows/reasons/profiles/tickets; only undefined-table errors are tolerated while other DB errors fail. | Validation/bounds tests cover days/from/to/limit/profileId; service tests assert caps and rethrow unexpected DB errors (missing-table fallback only). |
| NFR4 | Existing eval/QA/harness flows, agent behavior and model calls are unchanged; full local verification, coverage thresholds, planning checks and `git diff --check` pass. | Full `scripts/verify-local.sh`, targeted tests, coverage, planning checks and diff check recorded in `03`. |

## In scope

- Backend read-only `QualityTrendsService`, validator, routes and tests.
- Frontend typed client, Quality Trends view/route/nav/quick link and tests.
- OpenAPI spec/generated client and response contract updates.
- Planning suite and index rows.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Additive `GET /api/v1/projects/:projectId/quality/trends`; existing eval/QA routes unchanged; OpenAPI/client regenerated. | `backend/src/api/quality.js`, `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/EvalService.ts` |
| Database/migrations | None; read-only queries on existing `eval_runs`, `harness_runs`, `qa_verifications` with missing-table fallback. | `QualityTrendsService.js`; migrations 087/045/097 not modified |
| Frontend | New `QualityTrends.vue`, `api/qualityTrends.ts`, `/quality` + project child route, nav link, project quick link, validator schema. | `frontend/src/views/QualityTrends.vue`, `frontend/src/router/index.ts`, `frontend/src/App.vue`, `frontend/src/views/ProjectDetail.vue` |
| Agent/harness | None; no new events, model calls, judge scoring or runtime changes. | No `agent/` changes; issue-category scoring deferred as `00` D1 |
| Permissions/auth | Reuses `DASHBOARD_READ` + operator JWT + project membership/super_admin; agents denied. | `requireProjectReadAccess` in `backend/src/api/quality.js`, route tests |
| Background jobs/external calls | None. | No jobs/providers added |
| Downstream tickets | Closes UI/read-dashboard portions of fg-37 D1 and fg-161 D1; fg-37/fg-161 history untouched. | `00` D1–D4; fg-37/fg-161 not rewritten |
| Rollback | Revert commit; no migration/backfill to undo. | Additive routes/view/contracts |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Issue-category judge scoring and structured complete/score judge events — see `00` D1
- Global/cross-project aggregation — see `00` D2
- Calibration uploader and charting dependency — see `00` D3
- Dedicated judge phase event timeline — see `00` D4

## Dependencies

- Depends on: fg-37 eval storage/report API, fg-161 judge failure storage, fg-159 QA verification table/API, fg-41 harness runs/events conventions.
- Blocks: none.
