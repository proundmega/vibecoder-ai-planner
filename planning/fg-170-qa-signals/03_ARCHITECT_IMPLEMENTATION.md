# 03 — Implementation (fg-170)

## Plan

1. Add migration 102, shared QA signal helpers, ticket field/API/model/controller/validator/frontend store and tests — verify targeted backend/frontend tests.
2. Extend backend+agent profile QA policy schema, QA service retry/quarantine lifecycle/events/migration tests, and agent bug-fix processing — verify targeted backend/agent tests.
3. Update frontend profile editor QA policy controls and **API client/OpenAPI artifacts** — verify frontend tests/typecheck/build.
4. Run planning checks, `scripts/verify-local.sh`, matrix, `git diff --check`; record results and open PR.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/102_qa_signals.sql`, `102_qa_signals_rollback.sql`, `backend/src/migrations/apply.js` | CREATE/MODIFY | Additive `tickets.is_bug_fix`, QA retry/quarantine columns, `qa_quarantines` table/indexes; register after 098; rollback. |
| `backend/src/utils/qaSignals.js` | CREATE | Bug-fix alias extractor, QA policy defaults/bounds normalization, backoff helper, retryable error code set. |
| `backend/src/models/ticket.js`, `services/TicketService.js`, `controllers/ticketController.js`, `controllers/projectController.js`, `validators/tickets.js`, `api/openapi-spec.js`, `api/tickets.js`, `api/projects.js` | MODIFY | Tri-state bug-fix create/update/fromRow/API validator/controller/OpenAPI support, including project-scoped create validation/forwarding. |
| `backend/src/services/QaVerificationService.js`, `services/HarnessEventService.js` | MODIFY | Retry scheduling/backoff, failure streak, quarantine upsert/release/expiry, rerun block/reset, claim filtering, retry/quarantine events, mapRow metadata. |
| `backend/src/validators/repoProfiles.js` | MODIFY | Bounded QA policy schema/defaults. |
| `agent/src/main/java/com/vibecode/agent/model/Ticket.java`, `harness/QaTicketProcessor.java`, `harness/QaJob.java`, `harness/RepoProfile.java` | MODIFY | Strict bug-fix field parsing, explicit true/false/absent fallback, job retry metadata, strict bounded QA policy mirror. |
| `frontend/src/api/tickets.ts`, `api/qa.ts`, `api/repoProfiles.ts`, `components/TicketEditModal.vue`, `components/RepoProfileEditor.vue` | MODIFY | Tri-state bug-fix edit field/type; visible/editable QA retry/quarantine policy; QA metadata type. |
| `backend/src/__tests__/qaSignals.test.js`, `qaSignalsService.test.js`, `qaSignalsMigration.test.js`, `qaRetryPolicy.test.js`, `qaVerificationService.test.js`, `repoProfileService.test.js`, `ticketController.test.js`, `projectControllerTicketCreate.test.js`, `qaVerificationMigration.test.js`, `qaRoutes.test.js`, `integration/qaVerifications.integration.test.js`, `integration/docker.test.js` | CREATE/MODIFY | FR1/FR2/NFR1 backend unit, project-scoped route/controller and real-PG coverage (error-verdict retry/exhaustion/quarantine/expiry release, expired-lease attempts cap). |
| `agent/src/test/java/com/vibecode/agent/model/TicketTest.java`, `agent/src/test/java/com/vibecode/agent/harness/QaTicketProcessorTest.java`, `RepoProfileTest.java` | MODIFY | FR1/FR2 agent true/false/absent and strict policy tests. |
| `frontend/src/__tests__/ticketEditModal.test.ts`, `tickets.test.js`, `repoProfileEditor.test.ts` | MODIFY | FR1/FR2 frontend round-trip/edit/payload tests. |
| `planning/fg-170-qa-signals/`, `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | CREATE/MODIFY | Full planning suite and index rows. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/**` | MODIFY | Regenerated API artifacts for ticket bug-fix field. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + Frontend + Agent | `backend/src/__tests__/qaSignals.test.js`, `backend/src/__tests__/qaSignalsService.test.js`, `backend/src/__tests__/qaSignalsMigration.test.js`, `backend/src/__tests__/ticketController.test.js`, `frontend/src/__tests__/ticketEditModal.test.ts`, `frontend/src/__tests__/tickets.test.js`, `agent/src/test/java/com/vibecode/agent/model/TicketTest.java`, `agent/src/test/java/com/vibecode/agent/harness/QaTicketProcessorTest.java` | True/false/absent tri-state aliases, migration add/rollback, model/service/API/UI round-trip, agent explicit false overrides keywords and absent falls back | `cd backend && npx jest --runInBand src/__tests__/qaSignals.test.js src/__tests__/qaSignalsService.test.js src/__tests__/qaSignalsMigration.test.js src/__tests__/ticketController.test.js` `cd frontend && npx vitest run src/__tests__/ticketEditModal.test.ts src/__tests__/tickets.test.js` `cd agent && mvn -B test` |
| FR2 | Backend + Frontend + Agent | `backend/src/__tests__/qaRetryPolicy.test.js`, `backend/src/__tests__/qaVerificationService.test.js`, `backend/src/__tests__/repoProfileService.test.js`, `backend/src/__tests__/qaSignals.test.js`, `backend/src/__tests__/integration/qaVerifications.integration.test.js`, `frontend/src/__tests__/repoProfileEditor.test.ts`, `agent/src/test/java/com/vibecode/agent/harness/RepoProfileTest.java` | Default off behavior, bounded policy validation/editor/agent mirror, retry scheduling/backoff, cap/terminal failure, quarantine insert + rerun block + expiry release/reset, gate non-pass; real-PG error-verdict retry/exhaustion/quarantine/expiry release and migration rollback/reapply | `cd backend && npx jest --runInBand src/__tests__/qaRetryPolicy.test.js src/__tests__/qaVerificationService.test.js src/__tests__/repoProfileService.test.js src/__tests__/qaSignals.test.js` `cd frontend && npx vitest run src/__tests__/repoProfileEditor.test.ts` `cd agent && mvn -B test` |
| NFR1 | Full local verification | `backend/src/__tests__/qaSignalsMigration.test.js`, `backend/src/__tests__/qaRetryPolicy.test.js` | No unbounded loops/unknown event types, additive rollback, QA-disabled/review gates unchanged, OpenAPI/client fresh, planning checks clean | `bash scripts/verify-local.sh` |

Real-PG integration command (requires a disposable PostgreSQL/pgvector database; not runnable through the allowlisted matrix runner because it needs `--config`):

```bash
cd backend && DATABASE_URL=postgresql://postgres:changeme@127.0.0.1:<port>/vibecode ENCRYPTION_KEY=<key> npx jest --config jest.integration.config.js src/__tests__/integration/qaVerifications.integration.test.js --runInBand
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check at `cb71e502` | no blocking findings in self-check; independent PR review pending | targeted tests, matrix and local verification passed | pending independent review |
| 1 | Jenkins + local real-PG check | Cypress edit-modal selector indexes shifted by the new bug-fix select; PostgreSQL rejected untyped `$3` verdict parameter reuse in QA completion. | Fixed in `d78e3e77`: updated Cypress selectors to the assignee select; cast verdict parameter to `varchar`; reran QA real-PG integration. | targeted backend 24/24, frontend 94 files/912, typecheck/lint, real-PG 5/5 passed. |
| 1 (independent review) | Independent PR reviewer at `98a1d27c` | Blocking: `QaVerificationService._completeError` bound nine params with `$3` (verdict) unreferenced in SQL, so PostgreSQL rejected every error-verdict `complete()` with `could not determine data type of parameter $3` before retry/quarantine; unit mocks and real-PG test never exercised an error verdict. Non-blocking: `00` status evidence pointed at stale `cb71e502`; `03` matrix omitted real-PG coverage and review record was stale. | Fixed in `cad1b754`: removed unused verdict bind and renumbered `_completeError` params (`summary=$3`, `evidence=$4`, policy `$5`–`$8`); added unit placeholder-coverage assertion plus real-PG integration tests for exponential retry/backoff, retry exhaustion, quarantine insert/rerun rejection/claim blocking, TTL expiry release/streak reset, and migration 102 rollback/reapply; refreshed `00`/`03` evidence. | backend targeted 24/24 and full 297 suites/3943 tests; real-PG 7/7; planning/matrix (`--timeout 900`)/diff checks passed. |
| 2 (independent review) | Independent PR reviewer at `a8c01842` | Blocking: (1) expired leases consume claim attempts while retry logic only checked `retry_count`, allowing a `queued` row at `attempts=3` that could never be claimed or rerun; (2) `createProjectTicket` ignored `isBugFix` and the project-scoped POST route had no ticket-create validation. | Added `attempts < MAX_ATTEMPTS` to QA retry/quarantine decisions with `$9::int` in both error paths, terminal `retry_exhausted`/quarantine outcomes, unit + real-PG expired-lease attempt-cap regression; extracted/validated bug-fix signals in `createProjectTicket`, added `createProjectTicketSchema` validation on `POST /projects/:id/tickets`, regenerated OpenAPI/client artifacts, and added controller/schema/integration route tests. | `3a2f9448`; targeted backend 39/39, full backend 298 suites / 3949 tests, real-PG 8/8; re-review pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `cb71e502` | `bash scripts/verify-local.sh` passed (backend 297 suites / 3943 tests, frontend 94 files / 912 tests, contract 45, agent 1777 tests with 10 skipped, planning checks and generated API artifacts); `node planning/verify-matrix.js --suite fg-170` 3/3 passed; `git diff --check` clean | PR #656 in review; tests passed |
| 2026-12-30 | `d78e3e77` | Jenkins #1 fix: QA real-PG integration (`qaVerifications.integration.test.js`) 5/5 on disposable pgvector/pg17; backend `qaVerificationService`/`qaRetryPolicy` 24/24; frontend `npm test -- --run` 94 files / 912 tests, typecheck and lint passed; `git diff --check` clean | PR #656 Cypress selector and QA verdict parameter cast fixed. |
| 2026-12-30 | `cad1b754` | Independent review Round 1 fix: backend `qaRetryPolicy`/`qaVerificationService` 24/24; full backend `npm test -- --runInBand` 297 suites / 3943 tests; real-PG `qaVerifications.integration.test.js` 7/7 on disposable `pgvector/pgvector:pg17` with `ENCRYPTION_KEY` (and migration `102_qa_signals.sql` rollback -> reapply verified on the same DB); `node planning/check-planning.js`, `node planning/check-templates.js`, `node planning/verify-matrix.js --suite fg-170 --timeout 900` 3/3; `git diff --check` clean | PR #656 blocking finding resolved; awaiting re-review. |
| 2026-12-31 | `3a2f9448` | Targeted backend `qaRetryPolicy`/`projectControllerTicketCreate`/`ticketController` 39/39; full backend `npx jest --runInBand` 298 suites / 3949 tests; real-PG `qaVerifications.integration.test.js` 8/8; lint 0 errors; planning checks clean | PR #656 Round 2 blocking findings fixed; re-review pending |
