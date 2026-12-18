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
| `backend/src/migrations/*_project_intake_proposals.sql` + rollback | CREATE | Additive proposal table with bounded JSON/provenance/revision/status. |
| `backend/src/migrations/apply.js` | MODIFY | Register additive proposal migration in array order. |
| `backend/src/services/ProjectIntakeService.js`, `IntakeModelClient.js` | CREATE | Bounded generation via provider policy, strict validation/DAG, draft/approve/reject and transactional ticket creation. |
| `backend/src/controllers/projectIntakeController.js`, `backend/src/api/intake.js`, `backend/src/api/v1/index.js` | CREATE/MODIFY | Authenticated project intake proposal routes. |
| `backend/src/validators/intake.js` | CREATE | Bounded idea/constraints/draft/approval Joi schemas. |
| `backend/src/__tests__/projectIntakeMigration.test.js`, `projectIntakeService.test.js`, `projectIntakeRoutes.test.js` | CREATE | FR1–FR4/NFR1–NFR3 coverage. |
| `frontend/src/api/intake.ts` | CREATE | Typed proposal/generate/update/approve/reject wrappers. |
| `frontend/src/views/ProjectIntake.vue`, `frontend/src/components/IntakeDraftEditor.vue` | CREATE | Idea form, draft review/edit/errors/approve/reject and links. |
| `frontend/src/router/index.ts`, `frontend/src/views/ProjectDetail.vue` | MODIFY | Intake route and project entry link. |
| `frontend/src/__tests__/projectIntake.test.ts`, `projectIntakeView.test.ts` | CREATE | API/UI/error/approval/dependency coverage. |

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
| 0 | Independent implementation review | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
