# 03 — Implementation (fg-140)

## Plan

Ordered slices; each is independently verifiable:

1. **CI config storage/config API** — add additive migration 088 and rollback,
   config validator/service/controller routes, encryption/masking, test-connection
   call and config audit events; verify service/route/migration tests.
2. **Jenkins broker client and trigger flow** — add `JenkinsClient` (crumbs,
   bounded HTTP, safe URL/path validation, queue/build API), auto-trigger on
   harness publish, explicit idempotent retry route and build persistence; verify
   mock Jenkins tests and real-PG concurrency test.
3. **Reconciliation and webhook** — add bounded manager reconciler, signed
   webhook handler, monotonic status transitions and replay/out-of-order tests.
4. **Logs broker and redaction** — add offset/chunk log route, bounded fetch,
   secret/credential redaction and audit of log reads; verify sentinel tests.
5. **Merge/autonomy check integration** — normalize Jenkins check evidence by
   exact head SHA, merge it into `MergeService.gateChecks` and
   `AutonomyGateService.collectEvidence`; preserve provider-only behavior when
   config/flag is absent; verify gate regression tests.
6. **Agent + frontend integration** — add Java broker client/read-retry wiring
   and bounded redacted context; add `ProjectCiPanel` config UI and typed API
   client; verify Maven/Vitest/typecheck/contract tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/088_ci_jenkins.sql` | CREATE | `project_ci_configs`, `ci_builds`, `ci_build_events`, checks/unique active index. |
| `backend/src/migrations/088_ci_jenkins_rollback.sql` | CREATE | Drop 088 indexes/tables in reverse order. |
| `backend/src/migrations/apply.js` | MODIFY | Register 088 after `087_eval_harness.sql` in array order. |
| `backend/src/validators/ci.js` | CREATE | Joi schemas for project CI config, test connection, trigger/query/log bounds and webhook payload. |
| `backend/src/services/JenkinsClient.js` | CREATE | Bounded Jenkins REST client: URL/job validation, crumb/auth, trigger, queue/build status, consoleText fetch, normalized errors. |
| `backend/src/services/CiIntegrationService.js` | CREATE | Project config CRUD/encryption/masking/test, trigger idempotency, build reconciliation, webhook verification, log broker, check result mapping and audit helpers. |
| `backend/src/services/CiBuildReconciler.js` | CREATE | Bounded polling sweep for queued/running builds and stuck queue/build timeout transitions. |
| `backend/src/api/ci.js` | CREATE | Project config/test, ticket build/status/logs and signed webhook routes with OpenAPI JSDoc and scoped auth. |
| `backend/src/api/v1/index.js` | MODIFY | Mount CI router before generic project/ticket routes as required by route order. |
| `backend/src/services/HarnessRunService.js` | MODIFY | Trigger default Jenkins build idempotently after a published head/ticket review transition when project CI is enabled. |
| `backend/src/services/MergeService.js` | MODIFY | Add project Jenkins check evidence to `gateChecks` keyed by exact reviewed head SHA; fail closed when configured and missing/non-success. |
| `backend/src/services/AutonomyGateService.js` | MODIFY | Include Jenkins check result in collected evidence/final-diff/review gates using the same exact SHA key. |
| `backend/src/services/AgentNodeService.js` / `backend/src/middleware/agentRole.js` | MODIFY | Expose broker calls to existing `worker`/`reviewer` runtime grants without adding a Jenkins credential to runtime config. |
| `backend/src/manager/index.js` | MODIFY | Schedule bounded `CiBuildReconciler` sweep with existing manager job patterns. |
| `backend/src/__tests__/ciConfigService.test.js` | CREATE | FR1/NFR1 config CRUD, encryption/masking, update-preserve token, permissions, validation. |
| `backend/src/__tests__/ciRoutes.test.js` | CREATE | FR1/FR3/FR4/FR5/FR9/NFR2/NFR3/NFR5 route contracts, role/grant denial, traversal/SSRF/body/log bounds, audit. |
| `backend/src/__tests__/jenkinsClient.test.js` | CREATE | FR2/NFR2/NFR4 crumb, fixed parameters, redirects, timeouts, queue/build status mapping, redaction. |
| `backend/src/__tests__/ciIntegrationService.test.js` | CREATE | FR3/FR4/FR5/FR9/NFR4 idempotent trigger, reconcile, webhook signature/replay/monotonic, logs redaction, audit. |
| `backend/src/__tests__/mergeService.test.js`, `autonomyGate.test.js`, `autonomyMergeActor.test.js` | MODIFY | FR6/NFR6 exact-SHA break/pass/pending/failure, no queue on blocked check, provider-only regression. |
| `backend/src/__tests__/ciMigration.test.js` | CREATE | FR1/NFR6 088 registration, SQL contract, apply/rollback/re-apply real-PG test. |
| `backend/src/__tests__/integration/ciJenkins.integration.test.js` | CREATE | FR1/FR3/FR4/NFR1/NFR3/NFR4/NFR6 real-PG config/build persistence, concurrent trigger, disabled config and rollback. |
| `agent/src/main/java/com/vibecode/agent/service/CiClient.java` | CREATE | Typed backend broker client for ticket CI status/log/retry; no Jenkins URL/token config. |
| `agent/src/main/java/com/vibecode/agent/service/ApiService.java` | MODIFY | Add scoped broker methods used by `CiClient`; redact/bound excerpts. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` / `harness/HarnessTicketProcessor.java` / `harness/ReviewWorker.java` | MODIFY | Trigger/retry/read CI metadata and attach bounded redacted status/log context where configured; skip cleanly when disabled. |
| `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java` | CREATE | FR7/NFR1/NFR3 MockWebServer auth/grant, disabled skip, excerpt bounds, no secret in requests/prompts. |
| `frontend/src/api/ci.ts` | CREATE | Typed project CI config/test and ticket CI build/log wrappers; native fetch via `api/client.ts`. |
| `frontend/src/components/ProjectCiPanel.vue` | CREATE | Project owner/admin config form with masked write-only token, allowed/default job, check name, enabled toggle, test connection, error/loading states. |
| `frontend/src/views/ProjectDetail.vue` | MODIFY | Mount `ProjectCiPanel` with authorized state; keep non-authorized read-only/denied state. |
| `frontend/src/api/generated/**`, `backend/src/api/openapi-generated.json` | MODIFY | Regenerate API spec/client for CI routes and contracts. |
| `frontend/src/__tests__/projectCiPanel.test.ts` | CREATE | FR8/NFR1/NFR3 config/test/save/delete, masked token, permission states, API payload and error handling. |
| `planning/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | CREATE | Operational service-account setup, webhook secret/rotation, reconcile recovery, rollback and do-not rules. |

## Dependencies

- Existing services: `HarnessRunService`, `MergeService`, `AutonomyGateService`,
  `GitProjectService`, `AgentNodeService`, `Manager` jobs.
- Existing primitives: `backend/src/utils/crypto.js`, `redactText`/
  `SecretRedactor`, `assertSafeBaseUrl`, `agentRole` middleware, runtime
  provider/API-key configuration.
- Agent HTTP/JSON client in `ApiService`; frontend `api/client.ts` and
  generated OpenAPI types.

## Migration notes

- File: `backend/src/migrations/088_ci_jenkins.sql` +
  `088_ci_jenkins_rollback.sql`.
- Apply order: after `087_eval_harness.sql` in `backend/src/migrations/apply.js`.
- Backfill/rollback risk: no existing rows changed; new tables only. Rollback
  drops CI config/build/event tables; project repository/check data untouched.
- Feature flag `CI_INTEGRATION_ENABLED` defaults `false`; off means no triggers,
  no Jenkins check requirement and legacy Git-provider behavior.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + integration | `backend/src/__tests__/ciConfigService.test.js`, `ciRoutes.test.js`, `ciMigration.test.js` | CRUD, encrypted/masked secrets, update-preserves-token, test connection errors, validation/permissions, 088 table contracts | `cd backend && npm test -- ciConfigService.test.js ciRoutes.test.js ciMigration.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/jenkinsClient.test.js` | crumb fetch/retry, fixed parameters, path encoding, redirect refusal, timeouts, queue/build mapping, redacted errors | `cd backend && npm test -- jenkinsClient.test.js` |
| FR3 | Backend unit + integration | `backend/src/__tests__/ciIntegrationService.test.js`, `integration/ciJenkins.integration.test.js` | auto-trigger wiring, retry idempotency, allowlist/job/SHA validation, concurrent same-SHA trigger, published-head trigger | `cd backend && npm test -- ciIntegrationService.test.js` + `npm run test:integration -- ciJenkins` |
| FR4 | Backend unit + integration | `backend/src/__tests__/ciIntegrationService.test.js`, `ciRoutes.test.js`, `integration/ciJenkins.integration.test.js` | poll terminal transitions, signed webhook, duplicate/stale event, missing build reconciliation, pagination | `cd backend && npm test -- ciIntegrationService.test.js ciRoutes.test.js` + `npm run test:integration -- ciJenkins` |
| FR5 | Backend unit | `backend/src/__tests__/ciRoutes.test.js`, `ciIntegrationService.test.js`, `jenkinsClient.test.js` | log offset/chunk/truncation, redaction sentinel, foreign ticket/build 404, upstream error, no raw log persistence | `cd backend && npm test -- ciRoutes.test.js ciIntegrationService.test.js jenkinsClient.test.js` |
| FR6 | Backend unit | `backend/src/__tests__/mergeService.test.js`, `autonomyGate.test.js`, `autonomyMergeActor.test.js` | green success allows; missing/pending/failure/aborted blocks; wrong SHA ignored; disabled/absent config preserves provider-only gate | `cd backend && npm test -- mergeService.test.js autonomyGate.test.js autonomyMergeActor.test.js` |
| FR7 | Agent unit + backend | `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java`, `backend/src/__tests__/ciRoutes.test.js` | runtime credential route access, worker/reviewer grant denial, disabled skip, bounded redacted excerpt, no Jenkins secret in agent request/config | `cd agent && mvn -q -Dtest=CiClientTest test` + `cd backend && npm test -- ciRoutes.test.js` |
| FR8 | Frontend unit + contract | `frontend/src/__tests__/projectCiPanel.test.ts`, `frontend/src/__tests__/api-contract.test.ts` | load/edit/test/save/delete, token masking/preservation, permission states, validation/error, typed API contract | `cd frontend && npm test -- --run projectCiPanel.test.ts api-contract.test.ts && npm run typecheck` |
| FR9 | Backend unit | `backend/src/__tests__/ciRoutes.test.js`, `ciIntegrationService.test.js` | audit/event rows for config, trigger, transition, webhook, log read; actor/runtime identity; sentinel secret absent | `cd backend && npm test -- ciRoutes.test.js ciIntegrationService.test.js` |
| NFR1 | Backend + Agent + Frontend | `backend/src/__tests__/ciConfigService.test.js`, `ciRoutes.test.js`, `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java`, `frontend/src/__tests__/projectCiPanel.test.ts` | token/webhook sentinels absent from API/log/audit/agent/prompt responses; write-only token preserved | `cd backend && npm test -- ciConfigService.test.js ciRoutes.test.js` + `cd agent && mvn -q -Dtest=CiClientTest test` + `cd frontend && npm test -- --run projectCiPanel.test.ts` |
| NFR2 | Backend unit | `backend/src/__tests__/jenkinsClient.test.js`, `ciRoutes.test.js` | private/loopback/metadata URL rejection unless opt-in; userinfo/redirect/traversal/oversized response rejection; URL path encoding | `cd backend && npm test -- jenkinsClient.test.js ciRoutes.test.js` |
| NFR3 | Backend + Agent | `backend/src/__tests__/ciRoutes.test.js`, `ciIntegrationService.test.js`, `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java` | cross-project/ticket denial; wrong/revoked runtime role; arbitrary job rejection; bad/replayed webhook signature; human/agent forbidden paths | `cd backend && npm test -- ciRoutes.test.js ciIntegrationService.test.js` + `cd agent && mvn -q -Dtest=CiClientTest test` |
| NFR4 | Backend unit + integration | `backend/src/__tests__/ciIntegrationService.test.js`, `integration/ciJenkins.integration.test.js` | concurrent idempotent trigger, reconciler restart/stale row, Jenkins 5xx/timeout recovery, duplicate/out-of-order webhook, monotonic terminal state | `cd backend && npm test -- ciIntegrationService.test.js` + `npm run test:integration -- ciJenkins` |
| NFR5 | Backend unit | `backend/src/__tests__/ciRoutes.test.js`, `jenkinsClient.test.js`, `ciIntegrationService.test.js` | log chunk/offset/list/body caps, bounded reconcile batch, per-project trigger rate limit, response-size assertions | `cd backend && npm test -- ciRoutes.test.js jenkinsClient.test.js ciIntegrationService.test.js` |
| NFR6 | Backend unit + integration | `backend/src/__tests__/ciMigration.test.js`, `integration/ciJenkins.integration.test.js`, `mergeService.test.js`, `autonomyGate.test.js` | 088 apply/rollback/re-apply; flag default false; disabled config no trigger/gate change; existing merge/autonomy suites unchanged | `cd backend && npm test -- ciMigration.test.js mergeService.test.js autonomyGate.test.js` + `npm run test:integration -- ciJenkins` |

## Review record

No implementation reviews yet; planning PR review and each implementation
slice's independent review rounds are recorded here.

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| — | — | — | — | — |

## Results

No implementation yet; dated Results rows with verification evidence are
recorded when implementation slices ship and the suite is ready for closeout.
