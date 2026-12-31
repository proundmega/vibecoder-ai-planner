# 03 — Implementation (fg-182)

## Plan

1. Add migration 108 and refinement service/routes/tests for roadmap critique
   and revision history with explicit apply/discard — verify targeted Jest
   refinement service/route/migration tests.
2. Add `PlanningDraftService`, validators/controller/routes and tests for
   bounded preview drafting/validation and explicit transactional apply —
   verify targeted Jest planning draft service/route tests.
3. Add frontend API clients, intake refinement panel, planning draft panel and
   integrations — verify targeted Vitest tests, typecheck, lint and build.
4. Regenerate OpenAPI/client artifacts, document env/config in `.env.example`,
   reconcile fg-154 D1/fg-45 D1 and index rows, run planning/matrix/full local
   verification and real-PG migration apply/rollback.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/108_planning_coauthoring.sql` + `_rollback.sql` | CREATE | Additive refinement turns, append-only refinement events, planning draft previews and rollback. |
| `backend/src/migrations/apply.js` | MODIFY | Register migration 108 after migration 098. |
| `backend/src/services/ProjectIntakeService.js` | MODIFY | Add bounded refinement parsing/redaction/diff helpers and `refineProposal`/`listRefinements`/`applyRefinement`/`discardRefinement` with audit/turn caps. |
| `backend/src/services/PlanningDraftService.js` | CREATE | Template/file resolution, bounded provider call, strict draft/section validation, redaction/diff, preview storage and explicit transactional apply/discard. |
| `backend/src/controllers/projectIntakeController.js`, `backend/src/api/intake.js`, `backend/src/validators/intake.js` | MODIFY | Add refinement route handlers, Joi schemas and OpenAPI annotations. |
| `backend/src/controllers/planningDraftController.js`, `backend/src/api/planningDrafts.js`, `backend/src/validators/planningDrafts.js` | CREATE | Add planning draft preview/apply/discard handlers, Joi schemas and OpenAPI annotations. |
| `backend/src/api/v1/index.js`, `backend/src/validators/pathParams.js` | MODIFY | Mount planning drafts before generic planning file routes; add refinement/draft UUID path validation. |
| `backend/src/utils/envValidation.js`, `.env.example` | MODIFY | Validate/document co-authoring env bounds and `PLANNING_DRAFT_ENABLED`. |
| `backend/src/__tests__/projectIntakeRefinementService.test.js`, `projectIntakeRefinementRoutes.test.js`, `planningDraftService.test.js`, `planningDraftRoutes.test.js`, `planningCoauthoringMigration.test.js` | CREATE | FR1–FR5/NFR1–NFR3 backend service, route, bounds, redaction and migration tests. |
| `frontend/src/api/intake.ts`, `frontend/src/api/planningDraft.ts` | MODIFY/CREATE | Typed refinement and planning draft API wrappers. |
| `frontend/src/components/IntakeRefinementPanel.vue`, `PlanningDraftPanel.vue` | CREATE | Refinement conversation/review/apply UI and planning draft preview/apply UI. |
| `frontend/src/views/ProjectIntake.vue`, `frontend/src/views/TicketDetail.vue` | MODIFY | Integrate refinement panel in intake and planning draft panel in the ticket planning editor. |
| `frontend/src/__tests__/intakeRefinement.test.ts`, `intakeRefinementPanel.test.ts`, `planningDraft.test.ts`, `planningDraftPanel.test.ts`, `projectIntakeView.test.ts`, `ticketDetail.test.js` | CREATE/MODIFY | FR6 API/component/view integration tests and mocks. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/ProjectsService.ts`, `PlanningService.ts` | MODIFY | Regenerated OpenAPI and frontend client artifacts. |
| `planning/DONE/fg-154-project-intake-roadmap-decomposition/00_ARCHITECT_CHECKLIST.md`, `planning/DONE/fg-45-ticket-quality-gates/00_ARCHITECT_CHECKLIST.md` | MODIFY | Record D1 closure via fg-182. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-182 status consistently with this suite. |
| `planning/fg-182-planning-coauthoring/` | CREATE | Full planning suite (00–03). |

## Dependencies

- Depends on: fg-154 (intake proposals), fg-45 (planning templates/readiness),
  fg-38/fg-42 (budget/privacy), fg-51 (traceability contract untouched).
- Blocks: none; deferred follow-ups are recorded in `00`.

## Migration notes

- File: `backend/src/migrations/108_planning_coauthoring.sql` +
  `108_planning_coauthoring_rollback.sql`.
- Apply order: appended after `098_work_orchestration.sql` in
  `backend/src/migrations/apply.js`.
- Additive only: creates `project_intake_refinements`,
  `project_intake_refinement_events` (append-only trigger) and
  `ticket_planning_drafts`; no existing table altered, no backfill.
- Rollback removes only the new indexes, trigger/function and tables; existing
  intake proposals/events and ticket planning files remain.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/route | `backend/src/__tests__/projectIntakeRefinementService.test.js`, `backend/src/__tests__/projectIntakeRefinementRoutes.test.js` | Bounded refine request, critique/items/diff/audit/usage, admin/revision/state validation, no proposal/ticket writes | `cd backend && npx jest --runInBand src/__tests__/projectIntakeRefinementService.test.js src/__tests__/projectIntakeRefinementRoutes.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/projectIntakeRefinementService.test.js` | Strict schema failures, secret redaction, provider/privacy/budget/kill-switch failures, env output cap | `cd backend && npx jest --runInBand src/__tests__/projectIntakeRefinementService.test.js` |
| FR3 | Backend unit/route | `backend/src/__tests__/projectIntakeRefinementService.test.js`, `backend/src/__tests__/projectIntakeRefinementRoutes.test.js` | Chronological history, explicit apply revision bump/audit, stale base conflict, discard/idempotency, route validation | `cd backend && npx jest --runInBand src/__tests__/projectIntakeRefinementService.test.js src/__tests__/projectIntakeRefinementRoutes.test.js` |
| FR4 | Backend unit/route | `backend/src/__tests__/planningDraftService.test.js`, `backend/src/__tests__/planningDraftRoutes.test.js` | Template/custom resolution, assumptions/failure-modes section validation, redaction, caps, fail-closed policy errors, no planning writes | `cd backend && npx jest --runInBand src/__tests__/planningDraftService.test.js src/__tests__/planningDraftRoutes.test.js` |
| FR5 | Backend unit/route/migration | `backend/src/__tests__/planningDraftService.test.js`, `backend/src/__tests__/planningDraftRoutes.test.js`, `backend/src/__tests__/planningCoauthoringMigration.test.js` | Preview get, explicit atomic apply/stale/hash/rollback/replay, discard and route validation, migration storage | `cd backend && npx jest --runInBand src/__tests__/planningDraftService.test.js src/__tests__/planningDraftRoutes.test.js src/__tests__/planningCoauthoringMigration.test.js` |
| FR6 | Frontend unit | `frontend/src/__tests__/intakeRefinement.test.ts`, `frontend/src/__tests__/intakeRefinementPanel.test.ts`, `frontend/src/__tests__/planningDraft.test.ts`, `frontend/src/__tests__/planningDraftPanel.test.ts`, `frontend/src/__tests__/projectIntakeView.test.ts`, `frontend/src/__tests__/ticketDetail.test.js` | API clients, refinement request/apply/discard/stale/error states, planning draft generate/preview/apply/discard/errors, intake/ticket view integration | `cd frontend && npx vitest run src/__tests__/intakeRefinement.test.ts src/__tests__/intakeRefinementPanel.test.ts src/__tests__/planningDraft.test.ts src/__tests__/planningDraftPanel.test.ts src/__tests__/projectIntakeView.test.ts src/__tests__/ticketDetail.test.js` |
| NFR1 | Backend + Frontend | `backend/src/__tests__/projectIntakeRefinementService.test.js`, `backend/src/__tests__/planningDraftService.test.js`, `frontend/src/__tests__/intakeRefinementPanel.test.ts`, `frontend/src/__tests__/planningDraftPanel.test.ts` | 401/403/404/409 mappings, human-only auth, sentinel secrets absent, fixed safe provider errors, token-free UI, disabled/unconfigured fail closed | `cd backend && npx jest --runInBand src/__tests__/projectIntakeRefinementService.test.js src/__tests__/planningDraftService.test.js` `cd frontend && npx vitest run src/__tests__/intakeRefinementPanel.test.ts src/__tests__/planningDraftPanel.test.ts` |
| NFR2 | Backend unit | `backend/src/__tests__/projectIntakeRefinementService.test.js`, `backend/src/__tests__/planningDraftService.test.js` | Turn/in-progress/prompt/output/content caps, budget/token/kill-switch checks, usage logging stages, bounded requests | `cd backend && npx jest --runInBand src/__tests__/projectIntakeRefinementService.test.js src/__tests__/planningDraftService.test.js` |
| NFR3 | Migration + planning/contract | `backend/src/__tests__/planningCoauthoringMigration.test.js`, `frontend/src/__tests__/planningDraft.test.ts` | Migration registration/rollback, generated API artifacts, compatibility suites, lint/typecheck/build/planning checks | `cd backend && npx jest --runInBand src/__tests__/planningCoauthoringMigration.test.js` `bash scripts/check-generated-api.sh` `node planning/check-planning.js` `node planning/check-templates.js` |

## Verification commands

Standard local verification: `bash scripts/verify-local.sh`; planning/matrix:
`node planning/verify-matrix.js --suite fg-182`; migration real PG:
`cd backend && npm run db:migrate` against a disposable PostgreSQL 17 container
then apply rollback SQL and re-apply.

## Review checklist

- [x] Every FR/NFR has a passing row in the matrix.
- [x] Error paths and edge cases are covered, not only the happy path.
- [x] Migration has a rollback and is registered in apply.js.
- [x] API contract matches 02; OpenAPI/types regenerated if it changed.
- [x] No secret, .env, Jenkinsfile, or unrelated file touched.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-review (subagent; independent reviewer not available in this run) | 1 self-found: refinement failure messages could echo a raw provider error body before redaction pattern threshold; planning draft apply readiness refresh after commit needed best-effort handling | Fixed in implementation: fixed code-to-message mapping for refinement provider/policy failures with regression test, and post-commit readiness refresh logged warning; targeted tests green. Independent review remains pending for PR review. | Pending independent review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `36e3778b` | `bash scripts/verify-local.sh` passed: backend 298 suites / 3952 tests, frontend 98 files / 920 tests, 60% coverage thresholds, lint/typecheck/build, API contract, generated API artifacts, credential hygiene, planning/claim checks, agent 1773 tests (10 skipped); `node planning/verify-matrix.js --suite fg-182` 9/9 passed; migration 108 apply (13 statements)/rollback (3 new tables removed; existing tables preserved)/re-apply passed on disposable PostgreSQL 17 container with `vibecode` database; `git diff --check` clean | PR #668 in review (unmerged) |
| 2026-12-30 | `71c40238` | Docs/index update: PR #668 opened for implementation commits `36e3778b` + `71c40238`; no new test run recorded | In review (#668), unmerged |
