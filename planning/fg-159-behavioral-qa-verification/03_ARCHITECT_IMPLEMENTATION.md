# 03 — Implementation (fg-159)

## Plan

1. Extend repo profile schema/service/validator and editor with optional `qa`
   fields (`enabled`, `required`, `exercise`, `timeout_minutes`) and defaults —
   verify: profile backend + frontend tests.
2. Add `097_qa_verifications` migration/rollback, QA service/routes/events and
   enqueue/supersede/cancel/claim/lease/rerun lifecycle — verify: service, route
   and real-PG tests.
3. Add agent QA processor/worker/prompt/parser and read-only QA sandbox mode;
   run setup/services/exercise, HTTP/CLI evidence, bug base-vs-PR and strict
   report output — verify: agent unit tests.
4. Publish redacted PR report, store verdict/evidence, add ticket UI panel/rerun
   and required-pass hook into existing approval/merge gates/fix handoff —
   verify: backend/frontend tests and full regression suites.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/validators/repoProfiles.js`, `backend/src/utils/repoProfileRedaction.js`, `backend/src/services/RepoProfileService.js` | MODIFY | Optional bounded `qa` block (`enabled`, `required`, `exercise` 0–10, `timeout_minutes` 1–60), command secret checks, read-time redaction and persistence through the existing profile service. |
| `agent/src/main/java/com/vibecode/agent/harness/RepoProfile.java` | MODIFY | Strict mirror of the optional `qa` block with matching bounds/unknown-field rejection. |
| `backend/src/migrations/097_qa_verifications.sql` + `_rollback.sql`, `backend/src/migrations/apply.js` | CREATE/MODIFY | Additive QA verification table/indexes with `claimed_by_runtime BIGINT REFERENCES agent_runtimes(id)` and head/base refs; register after 096; rollback. |
| `backend/src/services/QaVerificationService.js`, `backend/src/api/qa.js`, `backend/src/api/v1/index.js` | CREATE/MODIFY | Enqueue/supersede/cancel/claim/lease/complete/fail/rerun/gate logic, bounded/redacted evidence, fix handoff, ticket/harness routes and OpenAPI docs. |
| `backend/src/middleware/agentRole.js`, `backend/src/validators/pathParams.js` | MODIFY | Reviewer project-grant check for `:qaId` routes; QA path UUID validation. |
| `backend/src/services/HarnessEventService.js`, `backend/src/services/ReviewGateService.js`, `backend/src/api/review.js` | MODIFY | Add `qa.*` event types; required-QA gate consulted by merge/autonomy and approval; existing behavior unchanged when QA disabled. |
| `backend/src/services/PhaseService.js`, `backend/src/services/TicketService.js` | MODIFY | Best-effort enqueue when a ticket enters review and cancel when it leaves review. |
| `agent/src/main/java/com/vibecode/agent/harness/QaWorker.java`, `QaJob.java`, `QaTicketProcessor.java`, `QaPromptBuilder.java`, `QaResultParser.java`, `QaReportPublisher.java` | CREATE | Claim/lease QA jobs, disposable read-only sandbox QA session, profile setup/exercise evidence, bug base-vs-PR reproduction, strict bounded/redacted report, COMMENT PR report publishing and model usage/budget tracking. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeConfigWriter.java`, `ReviewHarnessClient.java`, `HarnessConfig.java`, `AgentApp.java`, `AgentConfig.java`, `service/ApiService.java` | MODIFY | Read-only `QA` config mode (sandbox bash/read/grep allowed; edit/write/push denied), observer prompt session, `QA_VERIFICATION_ENABLED` flag, reviewer wiring and claim/heartbeat/complete/fail API client. |
| `frontend/src/components/RepoProfileEditor.vue`, `frontend/src/api/repoProfiles.ts`, `frontend/src/api/qa.ts`, `frontend/src/components/QaVerificationPanel.vue`, `frontend/src/views/TicketDetail.vue` | MODIFY/CREATE | QA profile fields; ticket QA status/verdict/evidence/limitations panel + rerun. |
| `backend/src/__tests__/qaVerificationService.test.js`, `qaRoutes.test.js`, `qaVerificationMigration.test.js`, integration `qaVerifications.integration.test.js`; `repoProfileService.test.js`, `reviewGateService.test.js`, `reviewApproveRoute.test.js`, `phaseService.test.js`, `ticketService.test.js` | CREATE/MODIFY | FR1/FR2/FR4/NFR1/NFR2 backend and hook coverage. |
| `agent/src/test/java/com/vibecode/agent/harness/QaPromptBuilderTest.java`, `QaResultParserTest.java`, `QaTicketProcessorTest.java`, `QaReportPublisherTest.java`; `OpenCodeConfigWriterTest.java`, `RepoProfileTest.java` | CREATE/MODIFY | FR1 strict profile/QA mode tests; FR3/NFR1 QA processor/parser/publisher/policy/bounds tests. |
| `frontend/src/__tests__/repoProfileEditor.test.ts`, `qaVerificationPanel.test.ts` | MODIFY/CREATE | FR1/FR4 UI controls/states. |
| `AGENTS.md`, `agent/README.md`, `agent/.env.example`, `agent/docker-compose.yml`, `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/**` | MODIFY | Document `QA_VERIFICATION_ENABLED` and regenerate tracked OpenAPI/client artifacts. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + Agent + Frontend | `backend/src/__tests__/repoProfileService.test.js`, `agent/src/test/java/com/vibecode/agent/harness/RepoProfileTest.java`, `frontend/src/__tests__/repoProfileEditor.test.ts` | QA defaults/bounds/validation/persistence; strict agent deserialization accepts `qa` and rejects unknown keys; disabled profile unchanged; editor fields | `cd backend && npm test -- repoProfileService.test.js` + `cd agent && mvn -q -Dtest=RepoProfileTest test` + `cd frontend && npm test -- --run src/__tests__/repoProfileEditor.test.ts` |
| FR2 | Backend unit + integration | `backend/src/__tests__/qaVerificationService.test.js`, `qaRoutes.test.js`, `integration/qaVerifications.integration.test.js` | Enqueue/idempotent/supersede/cancel/lease/reclaim/claim/complete/fail/rerun; migration rollback | `cd backend && npm test -- qaVerificationService.test.js qaRoutes.test.js qaVerificationMigration.test.js` + `cd backend && npm run test:integration -- qaVerifications` |
| FR3 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/QaTicketProcessorTest.java`, `QaPromptBuilderTest.java`, `QaResultParserTest.java` | Setup/exercise, HTTP/CLI evidence, bug base-vs-PR, missing-base partial, malformed/bounds, read-only policy | `cd agent && mvn -q -Dtest=QaTicketProcessorTest,QaPromptBuilderTest,QaResultParserTest test` |
| FR4 | Backend + Agent + Frontend | `backend/src/__tests__/qaRoutes.test.js`, `agent/.../QaResultParserTest.java`, `frontend/src/__tests__/qaVerificationPanel.test.ts` | Verdict/report storage/redaction, PR report, fix handoff, required-pass gate hook, UI states/rerun, no approve/merge/push | `cd backend && npm test -- qaRoutes.test.js` + `cd frontend && npm test -- --run src/__tests__/qaVerificationPanel.test.ts` + `cd agent && mvn -q -Dtest=QaResultParserTest test` |
| NFR1 | Agent + Backend security | `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java`, `backend/src/__tests__/qaVerificationService.test.js` | QA sandbox bash policy, no write/edit/push, secret/PII sentinel redaction, payload/prompt bounds, budget accounting | `cd agent && mvn -q -Dtest=OpenCodeConfigWriterTest test` + `cd backend && npm test -- qaVerificationService.test.js` |
| NFR2 | Full regression | existing `backend/src/__tests__/review*.test.js`, `harnessRunService.test.js`, `agent/src/test/java/.../ReviewWorkerTest.java`, frontend contract | QA-disabled no-op, migration rollback, existing review/fix/merge/autonomy suites, OpenAPI/client/validator checks | `bash scripts/verify-local.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | — | — |
| 1 | second | pending | — | — |
| 2 | planning review (PR #637) | 2 blocking: missing agent strict `RepoProfile`/tests for `qa`; `claimed_by_runtime UUID` mismatched `agent_runtimes.id` BIGINT | Added backend+agent profile model/tests and `claimed_by_runtime BIGINT REFERENCES agent_runtimes(id)` + migration coverage | Re-review pending |
| 3 | implementation review (PR #643) | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-29 | `259d0fbf` | `bash scripts/verify-local.sh` passed (backend 3766, frontend 903, agent 1713 tests, 10 skipped; planning checks and generated API artifacts check); fg-159 targeted backend/agent/frontend suites passed | PR #643 in review; tests passed |
| 2026-12-29 | `a57df010` | `qaVerifications.integration.test.js` passed against real PostgreSQL (3 tests); Jenkins PR #643 build #2 SUCCESS | PR #643 ready for review |
