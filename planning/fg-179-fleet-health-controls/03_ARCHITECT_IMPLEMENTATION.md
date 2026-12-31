# 03 — Implementation (fg-179)

## Plan

1. Add bounded `FleetHealthService`, Joi query validator and JWT/permission-
   gated `GET /api/v1/fleet/health` route with service and route tests.
2. Extend harness audit/event plumbing with `audit.operator` and transaction
   client support; add `HarnessRunService.forceCleanRestart` and
   `POST /api/v1/harness/runs/:runId/force-clean-restart` with unit/route and
   real-PG concurrency/integration tests.
3. Add typed frontend fleet health API, Fleet Health panel in Agent Fleet view
   and Vitest API/component tests.
4. Regenerate OpenAPI/client artifacts, reconcile fg-33 D10/fg-54 D13 and
   index docs, run planning/matrix/local checks and open PR.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/validators/fleetHealth.js` | CREATE | Joi schemas for fleet health query and force-clean-restart body. |
| `backend/src/services/FleetHealthService.js` | CREATE | Bounded, tenant-scoped, redacted node/runtime/model health queries and alert derivation. |
| `backend/src/api/fleetHealth.js` | CREATE | JWT/permission/project-scoped `GET /fleet/health` route with OpenAPI JSDoc. |
| `backend/src/api/v1/index.js` | MODIFY | Mount `/fleet` router before generic routes. |
| `backend/src/services/HarnessEventService.js` | MODIFY | Add `audit.operator` audit type and optional `db` client for transactional emission. |
| `backend/src/services/HarnessAuditService.js` | MODIFY | Add `audit.operator`, optional `db` client and `recordOperator` helper. |
| `backend/src/services/HarnessRunService.js` | MODIFY | Add transactional idempotent `forceCleanRestart` with leases/task/question updates, audit and post-commit reconcile. |
| `backend/src/api/harnessRuns.js` | MODIFY | Add JWT-only operator `POST /runs/:runId/force-clean-restart` route with Joi validation/OpenAPI JSDoc. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated spec with both routes. |
| `frontend/src/api/generated/services/HarnessService.ts` | MODIFY | Regenerated client methods for new operations. |
| `backend/src/__tests__/fleetHealthService.test.js` | CREATE | FR1/NFR1 service tests. |
| `backend/src/__tests__/fleetHealthRoutes.test.js` | CREATE | FR1/NFR1 route/authorization tests. |
| `backend/src/__tests__/harnessForceCleanRestart.test.js` | CREATE | FR3/NFR2 service transaction/idempotency/failure tests. |
| `backend/src/__tests__/harnessForceCleanRestartRoute.test.js` | CREATE | FR3/NFR2 route authorization/validation/status tests. |
| `backend/src/__tests__/integration/fleetHealthControls.integration.test.js` | CREATE | Real-PG fleet health SQL/redaction + force restart atomic/race/evidence tests. |
| `frontend/src/api/fleetHealth.ts` | CREATE | Typed fleet health API client with query serialization. |
| `frontend/src/components/FleetHealthPanel.vue` | CREATE | Fleet Health panel with summary, filters, drilldown, polling/refresh, empty/error states. |
| `frontend/src/views/AgentList.vue` | MODIFY | Embed permission-gated Fleet Health panel in Agent Fleet view. |
| `frontend/src/__tests__/fleetHealthApi.test.ts` | CREATE | FR2 API URL/query tests. |
| `frontend/src/__tests__/fleetHealthPanel.test.ts` | CREATE | FR2/NFR1 component/filter/polling/error tests. |
| `.env.example` | MODIFY | Document commented optional `FLEET_*` thresholds with safe defaults. |
| `planning/DONE/fg-33-durable-harness-execution/00_ARCHITECT_CHECKLIST.md` | MODIFY | Point D10 at fg-179 implementation PR (in review). |
| `planning/DONE/fg-54-agent-fleet/00_ARCHITECT_CHECKLIST.md` | MODIFY | Point D13 at fg-179 implementation PR (in review). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-179 in-review index row. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/API | `backend/src/__tests__/fleetHealthService.test.js`, `backend/src/__tests__/fleetHealthRoutes.test.js` | Alert derivation, bounded/scoped queries, project-pinned runtime visibility, cross-project failed-run isolation, filters/caps, redaction, env thresholds with invalid/out-of-range fallback, role/permission/membership/project/filter validation | `cd backend && npx jest --runInBand src/__tests__/fleetHealthService.test.js src/__tests__/fleetHealthRoutes.test.js` |
| FR2 | Frontend unit | `frontend/src/__tests__/fleetHealthApi.test.ts`, `frontend/src/__tests__/fleetHealthPanel.test.ts` | Query serialization, severity/count/alert rendering, filters/clear, drilldown links, empty/error/retry, bounded polling/cleanup, manual refresh | `cd frontend && npx vitest run src/__tests__/fleetHealthApi.test.ts src/__tests__/fleetHealthPanel.test.ts` |
| FR3 | Backend unit/API | `backend/src/__tests__/harnessForceCleanRestart.test.js`, `backend/src/__tests__/harnessForceCleanRestartRoute.test.js` | Validation/confirmation (strict literal boolean), atomic fail/lease/task/question/audit updates, evidence preservation, replay/idempotency, unconditional succeeded rejection even with an active lease, route auth/permission/project/status mapping | `cd backend && npx jest --runInBand src/__tests__/harnessForceCleanRestart.test.js src/__tests__/harnessForceCleanRestartRoute.test.js` |
| NFR1 | Backend unit/API | `backend/src/__tests__/fleetHealthService.test.js`, `backend/src/__tests__/fleetHealthRoutes.test.js`, `backend/src/__tests__/harnessForceCleanRestartRoute.test.js` | No secret exposure/redaction, LIMIT bounds, tenant scope, agent/legacy/cross-project denial, append-only audit and gate-preserving evidence path | `cd backend && npx jest --runInBand src/__tests__/fleetHealthService.test.js src/__tests__/fleetHealthRoutes.test.js src/__tests__/harnessForceCleanRestartRoute.test.js` |
| NFR2 | Backend unit/API | `backend/src/__tests__/harnessForceCleanRestart.test.js`, `backend/src/__tests__/harnessForceCleanRestartRoute.test.js` | Idempotent replay, concurrent/different-key terminal conflict, audit-failure rollback, reconcile-failure resilience; existing suites unchanged | `cd backend && npx jest --runInBand src/__tests__/harnessForceCleanRestart.test.js src/__tests__/harnessForceCleanRestartRoute.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-check (planning/verification/preflight) | None found | Planning/template/claims checks and targeted/full test commands run; independent human/agent review requested in PR | Pending independent review |
| 1 | Independent review (PR #664) | 3 blocking findings: (1) project-scoped health exposed null-project runtimes on shared nodes; (2) `getFailureCounts` filtered only by runtime ids with no project/tenant predicate, leaking cross-project failed runs/`last_error` and causing false crash-loop alerts; (3) `forceCleanRestart` allowed a succeeded run with an active lease to return 200, delete leases/reset tasks and audit instead of 409 per FR3. Non-blocking: invalid/out-of-range env values clamped instead of falling back to defaults; Joi `confirm` accepted coercible non-booleans; `02` status wording and bogus reserved-migration-105 claims. | Restricted project runtime visibility to `r.current_project_id = $3` matching `AgentNodeService`, with unit and real-PG visibility tests; added `COALESCE(r.project_id, t.project_id)` project/accessible-project/global scope predicate to `getFailureCounts` with unit and cross-project real-PG test; rejected `succeeded` unconditionally before lease mutation with unit and real-PG succeeded+active-lease tests; `envInt` now falls back to defaults on invalid/out-of-range values; `confirm` uses strict Joi boolean; updated `.env.example`, `01` and `02` wording/migration claims. Fixed in 3c6ba745. | Pending re-review (all blocking findings addressed) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | c4cb63ce | `bash scripts/verify-local.sh --quick` passed (backend 297 suites / 3952 tests, frontend 96 files / 916 tests, build, contract 45 tests, generated API artifacts, credential hygiene, planning checks, agent gate tests 30); `node planning/verify-matrix.js --suite fg-179` 5/5 passed; real-PG `fleetHealthControls.integration.test.js` 5/5 passed; `git diff --check` clean | PR #664 opened for review |
| 2026-12-30 | 3c6ba745 | Targeted fleet/force-restart unit+route 4 suites / 32 tests passed; real-PG `fleetHealthControls.integration.test.js` 7/7 passed (disposable DB); `bash scripts/verify-local.sh --quick` passed (backend 297 suites / 3954 tests, frontend 96 files / 916 tests, typecheck, build, contract 45 tests, generated API artifacts, credential hygiene, planning checks, agent gate 30); `node planning/verify-matrix.js --suite fg-179` 5/5 passed; `git diff --check` clean | Round 1 blocking findings fixed; PR #664 updated |
| 2026-12-31 | `3c6ba745` (rebased) | Rebased onto `master` after #661/#662/#663; generated API artifacts check passed; targeted backend fleet/force-restart 4 suites / 32 tests; full backend 320 suites / 4187 tests; backend lint 0 errors; targeted frontend fleet API/panel 8 tests; full frontend 107 files / 996 tests + typecheck/lint; planning/template/claims checks and `git diff --check` clean | PR #664 rebased (reconciled `HARNESS_ROADMAP.md` and OpenAPI generation); mergeable |
