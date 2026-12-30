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
| `backend/src/services/PhaseService.js`, `backend/src/services/TicketService.js`, `backend/src/services/HarnessRunService.js`, `backend/src/services/FixCompletionService.js`, `backend/src/services/FixRequestService.js` | MODIFY | Best-effort enqueue/cancel on every review transition path (PUT update, SQL reconcile/adoption, fix completion, idempotent phase reconcile); QA fix handoff uses an attempt-linked capped reviewer request and preserves `source: 'qa'` phase metadata. |
| `backend/src/providers/github/index.js`, `backend/src/providers/git/{github,gitlab,forgejo}.js`, `backend/src/services/GitProjectService.js`, `backend/src/api/git.js`, `backend/src/controllers/gitController.js`, `backend/src/validators/git.js` | MODIFY | Provider-neutral `POST /git/{ticketId}/review/report` publishes/updates marker-keyed QA reports on GitHub, GitLab and Forgejo/Gitea through the backend provider path. |
| `agent/src/main/java/com/vibecode/agent/harness/QaWorker.java`, `QaJob.java`, `QaTicketProcessor.java`, `QaPromptBuilder.java`, `QaResultParser.java`, `QaReportPublisher.java`, `service/GitHubService.java` | CREATE | Claim/lease QA jobs, disposable read-only sandbox QA session, profile setup/exercise evidence, bug base-vs-PR reproduction, strict bounded/redacted report, GitHub in-place report update and provider-neutral backend report publishing, setup-failure cleanup and model usage/budget tracking. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeConfigWriter.java`, `OpenCodeClient.java`, `ReviewHarnessClient.java`, `HarnessConfig.java`, `AgentApp.java`, `AgentConfig.java`, `service/ApiService.java`, `harness/v2-harness-tools.ts` | MODIFY | Read-only `QA` mode with V2 ordered permissions and write/edit tool omission, observer prompt session, `QA_VERIFICATION_ENABLED` flag, reviewer wiring, report publish client and claim/heartbeat/complete/fail API client. |
| `frontend/src/components/RepoProfileEditor.vue`, `frontend/src/api/repoProfiles.ts`, `frontend/src/api/qa.ts`, `frontend/src/components/QaVerificationPanel.vue`, `frontend/src/views/TicketDetail.vue` | MODIFY/CREATE | QA profile fields; ticket QA status/verdict/evidence/limitations panel + rerun. |
| `backend/src/__tests__/qaVerificationService.test.js`, `qaRoutes.test.js`, `qaVerificationMigration.test.js`, integration `qaVerifications.integration.test.js`, `reviewReportProvider.test.js`, `gitRoutes.test.js`, `repoProfileService.test.js`, `reviewGateService.test.js`, `reviewApproveRoute.test.js`, `phaseService.test.js`, `ticketService.test.js`, `harnessRunService.test.js`, `fixCompletionService.test.js`, `fixRequestService.test.js` | CREATE/MODIFY | FR1/FR2/FR4/NFR1/NFR2 backend, provider-report, lifecycle-hook and handoff cap coverage. |
| `agent/src/test/java/com/vibecode/agent/harness/QaPromptBuilderTest.java`, `QaResultParserTest.java`, `QaTicketProcessorTest.java`, `QaReportPublisherTest.java`, `QaWorkerTest.java`; `OpenCodeConfigWriterTest.java`, `OpenCodeClientTest.java`, `RepoProfileTest.java`, `ReviewPhaseReconcilerTest.java` | CREATE/MODIFY | FR1 strict profile/QA mode tests; FR3/NFR1 QA processor/parser/publisher/policy/bounds/V2 read-only/worker startup tests. |
| `frontend/src/__tests__/repoProfileEditor.test.ts`, `qaVerificationPanel.test.ts` | MODIFY/CREATE | FR1/FR4 UI controls/states. |
| `AGENTS.md`, `agent/README.md`, `agent/.env.example`, `agent/docker-compose.yml`, `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/**` | MODIFY | Document `QA_VERIFICATION_ENABLED` and regenerate tracked OpenAPI/client artifacts. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + Agent + Frontend | `backend/src/__tests__/repoProfileService.test.js`, `agent/src/test/java/com/vibecode/agent/harness/RepoProfileTest.java`, `frontend/src/__tests__/repoProfileEditor.test.ts` | QA defaults/bounds/validation/persistence; strict agent deserialization accepts `qa` and rejects unknown keys; disabled profile unchanged; editor fields | `cd backend && npm test -- repoProfileService.test.js` + `cd agent && mvn -q -Dtest=RepoProfileTest test` + `cd frontend && npm test -- --run src/__tests__/repoProfileEditor.test.ts` |
| FR2 | Backend unit + integration | `backend/src/__tests__/qaVerificationService.test.js`, `qaRoutes.test.js`, `integration/qaVerifications.integration.test.js` | Enqueue/idempotent/supersede/cancel/lease/reclaim/claim/complete/fail/rerun; migration rollback | `cd backend && npm test -- qaVerificationService.test.js qaRoutes.test.js qaVerificationMigration.test.js` + `cd backend && npm run test:integration -- qaVerifications` |
| FR3 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/QaTicketProcessorTest.java`, `QaPromptBuilderTest.java`, `QaResultParserTest.java` | Setup/exercise, HTTP/CLI evidence, bug base-vs-PR, missing-base partial, malformed/bounds, read-only policy | `cd agent && mvn -q -Dtest=QaTicketProcessorTest,QaPromptBuilderTest,QaResultParserTest test` |
| FR4 | Backend + Agent + Frontend | `backend/src/__tests__/qaRoutes.test.js`, `reviewReportProvider.test.js`, `gitRoutes.test.js`, `qaVerificationService.test.js`, `agent/.../QaResultParserTest.java`, `QaReportPublisherTest.java`, `frontend/src/__tests__/qaVerificationPanel.test.ts` | Verdict/report storage/redaction, provider-neutral PR report publish/update, attempt-linked capped fix handoff preserving qa source, required-pass gate hook, UI states/rerun, no approve/merge/push | `cd backend && npm test -- qaRoutes.test.js reviewReportProvider.test.js gitRoutes.test.js qaVerificationService.test.js` + `cd frontend && npm test -- --run src/__tests__/qaVerificationPanel.test.ts` + `cd agent && mvn -q -Dtest=QaResultParserTest,QaReportPublisherTest,QaWorkerTest test` |
| NFR1 | Agent + Backend security | `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java`, `OpenCodeClientTest.java`, `backend/src/__tests__/qaVerificationService.test.js` | QA sandbox bash policy, V2 read-only permissions, no write/edit tool installation, no write/edit/push, secret/PII sentinel redaction, payload/prompt bounds, budget accounting | `cd agent && mvn -q -Dtest=OpenCodeConfigWriterTest,OpenCodeClientTest test` + `cd backend && npm test -- qaVerificationService.test.js` |
| NFR2 | Full regression | existing `backend/src/__tests__/review*.test.js`, `harnessRunService.test.js`, `fixCompletionService.test.js`, `ticketService.test.js`, `agent/src/test/java/.../ReviewWorkerTest.java`, `reviewReportProvider.test.js`, frontend contract | QA-disabled no-op, rerun active-worker guard, migration rollback, migration-handoff real-PG test, existing review/fix/merge/autonomy suites, OpenAPI/client/validator checks | `bash scripts/verify-local.sh` + `cd backend && npm run test:integration -- qaVerifications` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | — | — |
| 1 | second | pending | — | — |
| 2 | planning review (PR #637) | 2 blocking: missing agent strict `RepoProfile`/tests for `qa`; `claimed_by_runtime UUID` mismatched `agent_runtimes.id` BIGINT | Added backend+agent profile model/tests and `claimed_by_runtime BIGINT REFERENCES agent_runtimes(id)` + migration coverage | Re-review pending |
| 3 | implementation review (PR #643) | 6 blocking: QA mode lacked V2 read-only rules and still installed write/edit tools; enqueue hooks missed normal PUT update, SQL reconciliation/adoption, fix completion and already-review reconcile; non-GitHub publisher crashed reviewer startup and was GitHub-only; rerun reset claimed rows and stale PR reports were adopted without update; `qa.required` without `qa.enabled` deadlocked gates; QA fix handoff bypassed attempt/fix-round/no-progress accounting and overwrote qa phase source | Fixed in `c76067d7`: QA/review V2 ordered permissions + write/edit tool omission; QA hooks on `TicketService.update`, `HarnessRunService.reconcileRun`, `FixCompletionService.complete` and idempotent `ReviewPhaseReconciler`; provider-neutral backend report route with GitHub/GitLab/Forgejo/Gitea in-place update and `QaWorker` backend publisher fallback; rerun rejects queued/claimed rows and terminal upsert is guarded; validator/editor/agent `required ⇒ enabled` with legacy gate fallback; handoff resolves/creates a completed request_changes attempt and passes attemptId/allowAnyVerdict/phaseSource qa; added unit/route/provider/frontend/real-PG regressions. Also fixed early setup-failure cleanup and added QaWorker tests. | Re-review pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-29 | `259d0fbf` | `bash scripts/verify-local.sh` passed (backend 3766, frontend 903, agent 1713 tests, 10 skipped; planning checks and generated API artifacts check); fg-159 targeted backend/agent/frontend suites passed | PR #643 in review; tests passed |
| 2026-12-29 | `a57df010` | `qaVerifications.integration.test.js` passed against real PostgreSQL (3 tests); Jenkins PR #643 build #2 SUCCESS | PR #643 ready for review |
| 2026-12-30 | `c76067d7` | `bash scripts/verify-local.sh` passed: backend 282 suites / 3790 tests, frontend 94 files / 904 tests + typecheck/lint/build, contract 42, agent 1719 tests (10 skipped), planning checks and generated API artifacts; real-PG `qaVerifications.integration.test.js` 4/4 passed (including attempt-linked capped handoff) | Addressed 6 blocking PR #643 review findings: V2 QA read-only policy/tool omission, complete QA enqueue/head-supersede hooks across update/reconcile/fix/review paths, provider-neutral report publish/update for non-GitHub providers, rerun active-worker guard + in-place report update, `qa.required ⇒ qa.enabled` validation/editor/gate fallback, and attempt-linked capped QA fix handoff preserving `source: 'qa'`; tests added for all fixes |
