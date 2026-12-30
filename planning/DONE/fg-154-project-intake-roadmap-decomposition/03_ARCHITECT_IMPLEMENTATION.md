# 03 — Implementation (fg-154)

## Plan

1. Add proposal migration/rollback and `ProjectIntakeService` model/schema/DAG
   validation with fake provider/privacy/budget adapters — verify
   `projectIntakeMigration.test.js`, `projectIntakeService.test.js`.
2. Add intake routes/validators and transactional batch approval with template/
   dependency mapping + authorization/audit/idempotency — verify
   `projectIntakeRoutes.test.js` and atomic rollback tests.
3. Add typed frontend client, intake form/draft editor UI and tests — verify
   `projectIntake.test.ts`, `projectIntakeView.test.ts`; run full suites,
   lint/typecheck/build, planning checks and a small live provider/stub smoke.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/091_project_intake_proposals.sql` + rollback | CREATE | Additive bounded proposal table, append-only intake audit events, ticket intake-link columns and indexes. |
| `backend/src/migrations/apply.js` | MODIFY | Register 091 after 090 in migration array order. |
| `backend/src/services/IntakeModelClient.js` | CREATE | Registry-scoped model resolution, server-side credential use, bounded timeout/one retry, token caps and safe errors. |
| `backend/src/services/ProjectIntakeService.js` | CREATE | Strict proposal schema/DAG validation, privacy/budget enforcement, draft revisions, atomic/idempotent approval and reject. |
| `backend/src/services/TicketService.js`, `backend/src/services/TicketPlanningService.js`, `backend/src/models/ticket.js`, `backend/src/models/project.js` | MODIFY | Optional transaction client path for existing ticket/template services and intake-link ticket fields. |
| `backend/src/controllers/projectIntakeController.js`, `backend/src/api/intake.js`, `backend/src/validators/intake.js`, `backend/src/validators/pathParams.js`, `backend/src/api/v1/index.js` | CREATE/MODIFY | Authenticated project intake proposal routes, bounded Joi schemas and route mounting before generic project routes. |
| `backend/src/__tests__/projectIntakeMigration.test.js`, `projectIntakeService.test.js`, `projectIntakeRoutes.test.js` | CREATE | FR1–FR4/NFR1–NFR3 coverage including model client, DAG/rollback and route validation tests. |
| `frontend/src/api/intake.ts` | CREATE | Typed proposal/generate/update/approve/reject wrappers. |
| `frontend/src/views/ProjectIntake.vue`, `frontend/src/components/IntakeDraftEditor.vue` | CREATE | Idea form, bounded constraints/budget/cost display, draft edit/remove/dependency validation, confirm approve/reject and created-ticket links. |
| `frontend/src/router/index.ts`, `frontend/src/views/ProjectDetail.vue` | MODIFY | Project intake route and project quick link. |
| `frontend/src/__tests__/projectIntake.test.ts`, `projectIntakeView.test.ts` | CREATE | API and UI/error/dependency/approval/reject/token-free coverage. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/ProjectsService.ts` | MODIFY | Regenerated OpenAPI/frontend client artifacts for intake routes. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + route | `backend/src/__tests__/projectIntakeService.test.js`, `backend/src/__tests__/projectIntakeRoutes.test.js` | Proposal creation permissions/bounds/provider-privacy-budget checks, provenance/audit, no tickets created | `cd backend && npm test -- projectIntakeService.test.js projectIntakeRoutes.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/projectIntakeService.test.js` | Strict JSON schema/limits/duplicate/DAG validation, malformed/excess/provider-error fail closed, no secret output | `cd backend && npm test -- projectIntakeService.test.js` |
| FR3 | Backend unit + route | `backend/src/__tests__/projectIntakeService.test.js`, `backend/src/__tests__/projectIntakeRoutes.test.js`, `backend/src/__tests__/projectIntakeMigration.test.js` | Edit revision validation, atomic approve rollback/idempotency/dependency mapping, reject immutability, route authorization | `cd backend && npm test -- projectIntakeService.test.js projectIntakeRoutes.test.js projectIntakeMigration.test.js` |
| FR4 | Frontend unit | `frontend/src/__tests__/projectIntake.test.ts`, `frontend/src/__tests__/projectIntakeView.test.ts` | Form/loading/error, draft edit/dependency display, approve/reject payloads/result links, token-free UI | `cd frontend && npm test -- --run projectIntake.test.ts projectIntakeView.test.ts` |
| NFR1 | Backend + Frontend | `backend/src/__tests__/projectIntakeService.test.js`, `backend/src/__tests__/projectIntakeRoutes.test.js`, `frontend/src/__tests__/projectIntake.test.ts`, `frontend/src/__tests__/projectIntakeView.test.ts` | Unauthorized project denial, malformed/prompt-injection treated as data, sentinel secrets absent from payload/DB/UI | `cd backend && npm test -- projectIntakeService.test.js projectIntakeRoutes.test.js` `cd frontend && npm test -- --run projectIntake.test.ts projectIntakeView.test.ts` |
| NFR2 | Backend unit | `backend/src/__tests__/projectIntakeService.test.js`, `backend/src/__tests__/projectIntakeRoutes.test.js` | Timeout/retry/cost cap/usage provenance, generation concurrency/idempotency | `cd backend && npm test -- projectIntakeService.test.js projectIntakeRoutes.test.js` |
| NFR3 | Migration + full suites | `backend/src/__tests__/projectIntakeMigration.test.js`, `backend/src/__tests__/projectIntakeService.test.js`, `frontend/src/__tests__/api-contract.test.ts` | Additive rollback safe; existing ticket/template tests pass; full suites/lint/typecheck/build pass | `bash scripts/verify-local.sh` `cd frontend && npm test -- --run api-contract.test.ts` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent implementation review | 3 blocking: UI approval ignored unsaved draft edits; provider response body was read without a byte bound before status/JSON handling; raw provider usage objects were forwarded into telemetry without redaction/bounds | Fixed in `c1247a89`: IntakeDraftEditor tracks dirty state and ProjectIntake auto-saves current normalized items/revision before approval; IntakeModelClient checks content-length and reads streamed bodies with a hard 512 KiB cap/cancel before status/JSON handling; IntakeModelClient returns only numeric usage and ProjectIntakeService logs only fixed numeric token fields, with regression tests | Re-reviewed: no blocking findings |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-18 | `c1247a89` | `bash scripts/verify-local.sh` passed: backend 249 suites / 3467 tests with coverage, frontend 87 files / 828 tests with coverage, lint/typecheck/build, API contract, generated artifacts, planning checks, agent 1622 tests; `node planning/verify-matrix.js --suite fg-154 --timeout 900` 7/7 passed; migration 091 apply/rollback pilot PostgreSQL transaction check passed | Implementation PR #604 in review; full local verification and matrix passed after review fixes |
| 2026-12-30 | `5b446518` | Merge evidence: PR #604 merged as `5b446518`; existing verification evidence above retained; no new test run recorded | Merged (PR #604); suite moved to `DONE/` and index labels reconciled |
