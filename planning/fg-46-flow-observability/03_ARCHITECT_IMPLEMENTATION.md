# 03 — Implementation (fg-46)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status (`00`).

## Plan

1. **Backend service and contract** — add `FlowMetricsService` (`deriveStage`,
   keyset scan/cap, optional aggregates, cache), Joi validator, route
   `/api/v1/metrics/flow`, OpenAPI schema and mount.
2. **Backend tests** — table-driven stage/auth/membership/cap/soft-delete/null/
   token-free coverage.
3. **Frontend** — typed `flowMetrics` API client, validator/contract test,
   `/flow` route + nav/project links, `FlowObservability.vue`, Vitest coverage.
4. **Generated artifacts and planning** — regenerate spec/client, update index
   labels and suite evidence, run full local verification + matrix + checks.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/FlowMetricsService.js` | CREATE | Framework-free read-only flow aggregation, canonical `deriveStage`, keyset scan/cap, optional null-safe sections, cache and statfs storage |
| `backend/src/validators/flowMetrics.js` | CREATE | Joi `projectId`/`window` query schema |
| `backend/src/api/flowMetrics.js` | CREATE | JWT + `DASHBOARD_READ` + membership/global route with OpenAPI JSDoc and METRICS_TOKEN rejection |
| `backend/src/api/v1/index.js` | MODIFY | Mount `flowMetricsRouter` at `/metrics` |
| `backend/src/api/openapi-spec.js` | MODIFY | Add `FlowMetrics` component schema |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated OpenAPI artifact |
| `backend/src/__tests__/flowMetricsService.test.js` | CREATE | FR1-FR10/NFR1-NFR2 service coverage |
| `backend/src/__tests__/flowMetricsRoutes.test.js` | CREATE | FR11/NFR3 route auth, Joi, global and OpenAPI coverage |
| `frontend/src/api/flowMetrics.ts` | CREATE | Typed flow metrics client and types |
| `frontend/src/api/validator.ts` | MODIFY | `FlowMetrics` response schema and nullable object/array validation fix |
| `frontend/src/api/generated/**` | MODIFY | Regenerated API client |
| `frontend/src/views/FlowObservability.vue` | CREATE | Flow/Harness observability view with bottleneck and null states |
| `frontend/src/router/index.ts` | MODIFY | Add `/flow` route with auth + `DASHBOARD_READ` |
| `frontend/src/App.vue` | MODIFY | Add Flow nav link |
| `frontend/src/views/ProjectDetail.vue` | MODIFY | Add project Flow quick link |
| `frontend/src/__tests__/flowMetricsApi.test.ts` | CREATE | API client and validator tests |
| `frontend/src/__tests__/flowObservabilityView.test.ts` | CREATE | View render/bottleneck/null/truncated/error/auth tests |
| `frontend/src/__tests__/api-contract.test.ts` | MODIFY | FlowMetrics contract fixture tests |
| `planning/fg-46-flow-observability/00-03` | MODIFY | Refresh active suite, evidence, matrix, results |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Update fg-46 index labels to In review |

## Dependencies

- `ProjectAccessService` (fg-45), existing harness/review/merge/QA/work tables
  (fg-31/32/33/36/40/41/44/45/159) and existing user JWT/permission middleware.
- No new migration; no agent change.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR1 deriveStage` precedence table + reconciliation/assigned fold | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR2 window` scopes done and WIP, stage counts unchanged | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR3 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR3 harness` run/step durations and missing tables | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR4 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR4 agent pool` busy/idle/starting/capacity, no failed | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR5 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR5 provider usage` tokens/cost/models, latency/errors null | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR6 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR6 review and fix` populated and missing tables null | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR7 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR7 merge metrics` merge_queue values, missing merge null | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR8 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR8 storage` statfs success/failure no path leak | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR9 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | `FR9 QA/tasks/readiness` bounded counts, judge null, missing null | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR10 | Backend unit + Frontend | `backend/src/__tests__/flowMetricsService.test.js`, `frontend/src/__tests__/flowObservabilityView.test.ts` | pagination/cap/exact-multiple truncation probe/soft delete + UI truncated warning | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| FR11 | Backend route + Frontend | `backend/src/__tests__/flowMetricsRoutes.test.js`, `frontend/src/__tests__/flowObservabilityView.test.ts` | JWT/permission/membership/global/METRICS_TOKEN/Joi + selector/route gating | `cd backend && npx jest --runInBand src/__tests__/flowMetricsRoutes.test.js` |
| FR12 | Contract + Frontend | `frontend/src/__tests__/flowMetricsApi.test.ts`, `frontend/src/__tests__/flowObservabilityView.test.ts`, `frontend/src/__tests__/api-contract.test.ts` | API URL client, validator/contract, view render/bottleneck/null/error/truncated/stale-response race | `cd frontend && npx vitest --run src/__tests__/flowMetricsApi.test.ts src/__tests__/flowObservabilityView.test.ts src/__tests__/api-contract.test.ts` |
| NFR1 | Backend unit + Frontend | `backend/src/__tests__/flowMetricsService.test.js`, `frontend/src/__tests__/flowObservabilityView.test.ts` | sentinel not in payload, no forbidden content keys, no raw JSON | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| NFR2 | Backend unit | `backend/src/__tests__/flowMetricsService.test.js` | all optional tables missing and old-schema `42703` column -> null, cap/cache bounded, no migration | `cd backend && npx jest --runInBand src/__tests__/flowMetricsService.test.js` |
| NFR3 | Full local | `backend/src/__tests__/flowMetricsRoutes.test.js`, `backend/src/__tests__/metricsApi.test.js` | OpenAPI documented, scrape separation, generated artifacts, full suite green | `bash scripts/verify-local.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-review at `a667b68d` (independent reviewer pending) | None blocking; tightened nullable object/array validator handling, `METRICS_TOKEN` rejection and missing-table/null tests during implementation | Covered in `flowMetricsService.test.js`, `flowMetricsRoutes.test.js`, `flowMetricsApi.test.ts` and `flowObservabilityView.test.ts` | pending independent review |
| 1 | Independent review round 1 of PR #657 (implementation `a667b68d`, head `96ca4827`) | 1. [Medium] `FlowMetricsService.scanTickets` never fetched the extra probe row when `FLOW_MAX_SCAN_TICKETS` was an exact multiple of page size, so exact-multiple caps returned `truncated:false`. 2. [Medium] `FlowObservability.vue` silently dropped user selection/window changes while a request was `inFlight`, leaving stale metrics from the previous scope. 3. Doc/claim mismatch: `01` NFR2/`02` claimed optional table/column probes degraded to `null`, but `isUndefinedTable()` only handled `42P01`, not `42703` undefined column. 4. Non-blocking: background poll loading flicker. | Fixed in `974f3110`: `scanTickets` fetches one probe row once the remaining budget fits in a page (exact-multiple truncation and exactly-at-cap not-truncated tests); `FlowObservability.vue` uses a request token so the latest scope wins, clears prior-scope metrics on selection/window changes, and refreshes background polls without toggling loading (unresolved-request race test); `isUndefinedTable()` maps `42703`/undefined-column messages to `null` with an old-schema regression test and `01`/`02` updated; poll flicker removed. | Blocking findings resolved; targeted/full tests and matrix green (see Results) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `a667b68d` | `bash scripts/verify-local.sh` (backend 295 suites / 3980 tests, coverage 81.02% lines; frontend 96 files / 921 tests, coverage 92.46% lines; contract 47 tests; agent 1773 tests with 10 skipped; generated artifacts + planning + build passed); `node planning/verify-matrix.js --suite fg-46` 15/15 passed | PR #657 in review; tests passed |
| 2026-12-30 | `974f3110` | Targeted: `backend` `flowMetricsService.test.js` + `flowMetricsRoutes.test.js` (61 tests; exact-multiple cap + `42703` old-schema regressions), `frontend` `flowObservabilityView.test.ts` + `flowMetricsApi.test.ts` (12 tests; unresolved-request race regression), `npm run typecheck` + `npm run lint` passed. Full `bash scripts/verify-local.sh` passed (backend 295 suites / 3983 tests, coverage 81.02% lines; frontend 96 files / 922 tests, coverage 92.45% lines; contract 47 tests; agent 1773 tests with 10 skipped; planning/claim checks + generated artifacts + build). `node planning/verify-matrix.js --suite fg-46 --timeout 900` 15/15 passed; `node planning/check-planning.js`, `node planning/check-templates.js`, `git diff --check` passed. | Round 1 findings resolved; PR #657 updated awaiting re-review |
