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
| `backend/src/services/RepoProfileService.js`, `backend/src/validators/repoProfiles.js`, `agent/src/main/java/com/vibecode/agent/harness/RepoProfile.java` | MODIFY | Optional bounded `qa` block defaults/validation in backend and strict agent model (unknown fields still rejected). |
| `backend/src/migrations/097_qa_verifications.sql` + `_rollback.sql`, `backend/src/migrations/apply.js` | CREATE/MODIFY | Additive QA verification table/indexes with `claimed_by_runtime BIGINT REFERENCES agent_runtimes(id)`; register after 096; rollback. |
| `backend/src/services/QaVerificationService.js`, `backend/src/api/qa.js` | CREATE | Enqueue/supersede/cancel/claim/lease/complete/fail/rerun/report logic + ticket/harness routes and OpenAPI docs. |
| `backend/src/services/HarnessEventService.js`, `backend/src/services/ReviewGateService.js`/merge gate | MODIFY | Add `qa.*` event types; required-pass consultation hook, existing behavior unchanged when QA disabled. |
| `agent/src/main/java/com/vibecode/agent/harness/QaWorker.java`, `QaTicketProcessor.java`, `QaPromptBuilder.java`, `QaResultParser.java` | CREATE | Claim/lease QA jobs, disposable read-only sandbox QA session, base-vs-PR bug reproduction, strict bounded report. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeConfigWriter.java`, `AgentApp.java`, `ReviewWorker.java`/`HarnessConfig.java` | MODIFY | QA prompt mode with sandbox bash + no write/edit/push, flag/wiring and reviewer runtime polling. |
| `frontend/src/components/RepoProfileEditor.vue`, `frontend/src/views/TicketDetail.vue`, `frontend/src/api/qa.ts` | MODIFY/CREATE | QA profile fields; ticket QA status/verdict/evidence panel + rerun. |
| `backend/src/__tests__/qaVerificationService.test.js`, `qaRoutes.test.js`, integration `qaVerifications.integration.test.js`, `repoProfileService.test.js` | CREATE/MODIFY | FR1/FR2/FR4/NFR1/NFR2 coverage. |
| `agent/src/test/java/com/vibecode/agent/harness/Qa*Test.java`, `OpenCodeConfigWriterTest.java`, `RepoProfileTest.java` | CREATE/MODIFY | FR1 strict profile `qa`/unknown-field tests; FR3/NFR1 QA processor/parser/policy/bounds tests. |
| `frontend/src/__tests__/repoProfileEditor.test.ts`, `qaVerificationPanel.test.ts` | MODIFY/CREATE | FR1/FR4 UI controls/states. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + Agent + Frontend | `backend/src/__tests__/repoProfileService.test.js`, `agent/src/test/java/com/vibecode/agent/harness/RepoProfileTest.java`, `frontend/src/__tests__/repoProfileEditor.test.ts` | QA defaults/bounds/validation/persistence; strict agent deserialization accepts `qa` and rejects unknown keys; disabled profile unchanged; editor fields | `cd backend && npm test -- repoProfileService.test.js` + `cd agent && mvn -q -Dtest=RepoProfileTest test` + `cd frontend && npm test -- --run src/__tests__/repoProfileEditor.test.ts` |
| FR2 | Backend unit + integration | `backend/src/__tests__/qaVerificationService.test.js`, `qaRoutes.test.js`, `integration/qaVerifications.integration.test.js` | Enqueue/idempotent/supersede/cancel/lease/reclaim/claim/complete/fail/rerun; migration rollback | `cd backend && npm test -- qaVerificationService.test.js qaRoutes.test.js` + `cd backend && npm run test:integration -- qaVerifications` |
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

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | Not run | — |
