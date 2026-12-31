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
| `backend/src/migrations/apply.js` | MODIFY | Register migration 108 after upstream migrations through 109 (end of array). |
| `backend/src/services/ProjectIntakeService.js` | MODIFY | Add bounded refinement parsing/redaction/diff helpers (all model inputs redacted/delimited, stale `generating` recovery) and `refineProposal`/`listRefinements`/`applyRefinement`/`discardRefinement` with audit/turn caps. |
| `backend/src/services/PlanningDraftService.js` | CREATE | Template/file resolution, bounded provider call, strict draft/section validation, redaction/diff (preview diff redacted), preview-only usage logging (`skipPlanningUpdate`), ticket-row-locked transactional apply/discard. |
| `backend/src/services/UsageLogger.js`, `backend/src/services/TicketPlanningService.js` | MODIFY | Add `skipPlanningUpdate` option for preview logging; ticket-row lock and no-op insert conflict (`PLANNING_VERSION_CONFLICT`) in `upsertWithClient`. |
| `backend/src/controllers/projectIntakeController.js`, `backend/src/api/intake.js`, `backend/src/validators/intake.js` | MODIFY | Add refinement route handlers, Joi schemas and OpenAPI annotations. |
| `backend/src/controllers/planningDraftController.js`, `backend/src/api/planningDrafts.js`, `backend/src/validators/planningDrafts.js` | CREATE | Add planning draft preview/apply/discard handlers, Joi schemas and OpenAPI annotations. |
| `backend/src/api/v1/index.js`, `backend/src/validators/pathParams.js` | MODIFY | Mount planning drafts before generic planning file routes; add refinement/draft UUID path validation. |
| `backend/src/utils/envValidation.js`, `.env.example` | MODIFY | Validate/document co-authoring env bounds and `PLANNING_DRAFT_ENABLED`. |
| `backend/src/__tests__/projectIntakeRefinementService.test.js`, `projectIntakeRefinementRoutes.test.js`, `planningDraftService.test.js`, `planningDraftRoutes.test.js`, `planningCoauthoringMigration.test.js`, `integration/planningCoauthoring.integration.test.js` | CREATE | FR1–FR5/NFR1–NFR3 backend service, route, bounds, redaction, migration and real-PG concurrency tests. |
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
| FR5 | Backend unit/route/migration/integration | `backend/src/__tests__/planningDraftService.test.js`, `backend/src/__tests__/planningDraftRoutes.test.js`, `backend/src/__tests__/planningCoauthoringMigration.test.js`, `backend/src/__tests__/integration/planningCoauthoring.integration.test.js`, `backend/src/__tests__/ticketPlanning.test.js` | Preview get, explicit atomic apply/stale/hash/rollback/replay, ticket-row lock/no-op conflict, concurrent draft apply/manual-save race, discard and route validation, migration storage | `cd backend && npx jest --runInBand src/__tests__/planningDraftService.test.js src/__tests__/planningDraftRoutes.test.js src/__tests__/planningCoauthoringMigration.test.js src/__tests__/ticketPlanning.test.js`; real-PG integration run recorded in Results |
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
| 1 | Independent review (PR #668) | 3 blocking: (1) preview `PlanningDraftService.generateDraft` called `UsageLogger.log` with ticketId/fileKey, whose `ticket_planning` usage-column update violated FR4 generation-never-writes-`ticket_planning`; (2) `buildRefinementPrompt` embedded untrusted `proposal.idea` and `baseItems` unredacted; (3) concurrent draft applies could both pass stale checks and report success while only one `ticket_planning` version was written (draft-only lock, unlocked latest read, `ON CONFLICT DO NOTHING` reported computed version). Nonblocking: diff preview exposed unredacted base lines; stuck `generating` refinement blocked proposals forever; frontend did not refresh planning files/status/usage after apply; `PLANNING_DRAFT_ENABLED` was default-on instead of documented opt-in safety; OpenAPI omitted 502/504. | Fixed in `2534f3c3`: `UsageLogger.log` supports `skipPlanningUpdate` (preview generation uses it; regression test uses the real `UsageLogger` path); all intake/refinement model inputs (idea, current items, feedback, base branch) are redacted and delimited with sentinel tests; apply + `TicketPlanningService.upsertWithClient` lock the ticket row, no-op insert raises `PLANNING_VERSION_CONFLICT`, and real-PG concurrency tests cover draft-vs-draft and draft-vs-manual-save; diff preview is redacted; stale `generating` turns reset to failed `INTAKE_REFINEMENT_TIMEOUT` after `INTAKE_REFINE_STALE_GENERATING_SECONDS` with audit test; UI refreshes planning files/status/readiness/usage after apply with test; `PLANNING_DRAFT_ENABLED` defaults to false consistently in code/docs/`.env.example`; OpenAPI 502/504 responses added and artifacts regenerated. Targeted, full local and real-PG integration verification green. | Resolved; ready for re-review |
| 2 | Independent review (PR #668 at `b5d02451`) | Blocking: `parseRefinementModelOutput` left `items[].template` unredacted, so secret-shaped template strings passed validation and could persist/apply. Nonblocking: prompt builders embedded unredacted `defaultTemplate` / `templateName` / `fileKey` and `PlanningDraftService` clipped description/base content before redaction; refinement UI did not display `proposedItems` or field-level `diff.changes`; stale-`generating` recovery could race a late completion overwrite; PR description stale; planning Results referenced pre-rebase SHAs. | Fixed in `cd7717c8`: redact `template` before re-validation (fail closed if redaction invalidates it) with secret sentinel regression; redact prompt fields before clipping; render proposed items and diff changes in `IntakeRefinementPanel` with test coverage; guard proposed/failed updates with `status = 'generating'` and return the current row if recovery won the race; update planning evidence and PR description. | targeted backend 35/35, full backend 309 suites / 4097 tests, real-PG 2/2, frontend 106 files / 975 tests + typecheck/lint passed; re-review pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `f0ca678a` | `bash scripts/verify-local.sh` passed: backend 298 suites / 3952 tests, frontend 98 files / 920 tests, 60% coverage thresholds, lint/typecheck/build, API contract, generated API artifacts, credential hygiene, planning/claim checks, agent 1773 tests (10 skipped); `node planning/verify-matrix.js --suite fg-182` 9/9 passed; migration 108 apply (13 statements)/rollback (3 new tables removed; existing tables preserved)/re-apply passed on disposable PostgreSQL 17 container with `vibecode` database; `git diff --check` clean | PR #668 in review (unmerged) |
| 2026-12-30 | `a704f767` | Docs/index update: PR #668 opened for implementation commits `f0ca678a` + `a704f767`; no new test run recorded | In review (#668), unmerged |
| 2026-12-30 | `2534f3c3` | Round 1 fixes verified: `bash scripts/verify-local.sh` passed (backend 298 suites / 3959 tests, frontend 98 files / 921 tests, 60% coverage, lint/typecheck/build, API contract 45 tests, generated API artifacts up to date, credential hygiene, planning/claim checks, agent 1773 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-182` 9/9 passed; `DATABASE_URL=postgresql://postgres:changeme@localhost:55432/vibecode ... npx jest --config jest.integration.config.js --runInBand src/__tests__/integration/planningCoauthoring.integration.test.js` 2/2 passed on a fresh disposable `pgvector/pgvector:pg17` PostgreSQL 17 container applying the full registered migration chain including 108; `git diff --check` clean | Round 1 blocking findings resolved; PR #668 in review (unmerged) |
| 2026-12-30 | `f7adfbce` (docs follow-up; fix `2534f3c3`) | Docs update: Round 1 review record/Results and `01`/`02`/`.env.example` claims aligned; `node planning/check-planning.js`, `node planning/check-templates.js`, `node planning/check-claims.js`, `bash scripts/check-credential-hygiene.sh`, `git diff --check` passed | In review (#668), unmerged |
| 2026-12-31 | `cd7717c8` | Targeted backend `projectIntakeRefinementService`/`planningDraftService`/routes/migration 35/35; full backend `npx jest --runInBand` 309 suites / 4097 tests; real-PG `planningCoauthoring.integration.test.js` 2/2 on disposable pgvector/pg17; frontend `npm test -- --run` 106 files / 975 tests, typecheck and lint passed; planning/templates/claims checks and `git diff --check` clean | PR #668 Round 2 blocking finding fixed; nonblocking observations addressed |
| 2026-12-31 | `2534f3c3` (rebased) | Rebased onto `master` after #664/#665/#666/#673; `apply.js` conflict resolved with migration 108 appended after upstream 099/101/102/107/104/109; generated API artifacts check passed; `bash scripts/verify-local.sh --quick` passed (backend 329 suites / 4270 tests, frontend 111 files / 1017 tests, contract 51, env migration 92, policy 49 + clean, planning checks, credential hygiene, agent gate tests 30); real-PG `planningCoauthoring.integration.test.js` 2/2 on disposable pg17 after full migration apply; `git diff --check` clean | PR #668 rebased, unmerged |
