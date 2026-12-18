# 03 — Implementation (fg-140)

## Plan

Ordered slices; each is independently verifiable:

1. **CI config storage/config API** — add additive migration 088 and rollback,
   config validator/service/controller routes, encryption/masking, `requiredCheck`
   and webhook-secret generate/rotate/clear lifecycle, test-connection call and
   project-level audit events; verify service/route/migration tests.
2. **Jenkins broker client and trigger flow** — add `JenkinsClient` (crumbs,
   bounded HTTP, safe URL/path validation, queue/build API), auto-trigger on
   harness publish, worker-only explicit idempotent retry route and build
   persistence; verify mock Jenkins tests and real-PG concurrency test.
3. **Reconciliation and webhook** — add bounded manager reconciler, signed
   webhook handler with persisted `ci_webhook_deliveries` replay uniqueness,
   unmatched-delivery audit and monotonic status transitions.
4. **Logs broker and redaction** — add offset/chunk log route, bounded fetch,
   secret/credential redaction and audit of log reads; verify sentinel tests.
5. **Merge/autonomy check integration** — normalize Jenkins check evidence by
   exact head SHA, implement `required_check` interactions with
   `merge_require_checks`/`merge_checks_required`, merge it into
   `MergeService.gateChecks` and `AutonomyGateService.collectEvidence`; preserve
   provider-only behavior when config/flag is absent; verify gate regression tests.
6. **Agent + frontend integration** — add Java broker client with worker
   trigger/retry and worker/reviewer read-only status/log wiring plus bounded
   redacted context; add `ProjectCiPanel` config UI with required-check and
   webhook-secret controls and typed API client; verify Maven/Vitest/typecheck/contract tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/088_ci_jenkins.sql` | CREATE | `project_ci_configs` (nullable webhook secret, `required_check`), `ci_builds`, `ci_audit_events` (nullable ticket/build refs), `ci_webhook_deliveries` (unique delivery replay key), checks/unique active index. |
| `backend/src/migrations/088_ci_jenkins_rollback.sql` | CREATE | Drop 088 indexes/tables in reverse order. |
| `backend/src/migrations/apply.js` | MODIFY | Register 088 after `087_eval_harness.sql` in array order. |
| `backend/src/validators/ci.js` | CREATE | Joi schemas for project CI config, test connection, trigger/query/log bounds and webhook payload. |
| `backend/src/services/JenkinsClient.js` | CREATE | Bounded Jenkins REST client: URL/job validation, crumb/auth, trigger, queue/build status, consoleText fetch, normalized errors. |
| `backend/src/services/CiIntegrationService.js` | CREATE | Project config CRUD/encryption/masking/test, requiredCheck/checkName validation, webhook-secret generate/rotate/clear, trigger idempotency, build reconciliation, webhook delivery/replay, log broker, check result mapping and project-level audit helpers. |
| `backend/src/services/CiBuildReconciler.js` | CREATE | Bounded polling sweep for queued/running builds and stuck queue/build timeout transitions. |
| `backend/src/api/ci.js` | CREATE | Project config/test/webhook-secret, worker-trigger/ticket read/log and signed webhook routes with OpenAPI JSDoc and scoped auth. |
| `backend/src/api/v1/index.js` | MODIFY | Mount CI router before generic project/ticket routes as required by route order. |
| `backend/src/services/HarnessRunService.js` | MODIFY | Trigger default Jenkins build idempotently after a published head/ticket review transition when project CI is enabled. |
| `backend/src/services/MergeService.js` | MODIFY | Add Jenkins check evidence to `gateChecks` keyed by exact reviewed head SHA; implement `required_check`/`merge_require_checks`/`merge_checks_required` interactions and fail closed on required missing/non-success. |
| `backend/src/services/AutonomyGateService.js` | MODIFY | Include requiredCheck-gated Jenkins check evidence/final-diff/review gates using the exact SHA key; optional check blocks only when named required. |
| `backend/src/services/AgentNodeService.js` / `backend/src/middleware/agentRole.js` | MODIFY | Expose trigger/retry to `worker` grants and status/list/logs to `worker`/`reviewer` grants without adding a Jenkins credential to runtime config; reviewers denied trigger/retry. |
| `backend/src/manager/index.js` | MODIFY | Schedule bounded `CiBuildReconciler` sweep with existing manager job patterns. |
| `backend/src/__tests__/ciConfigService.test.js` | CREATE | FR1/NFR1 config CRUD, encryption/masking, update-preserve token, requiredCheck validation, webhook-secret generate/rotate/clear one-time reveal/invalidation, permissions. |
| `backend/src/__tests__/ciRoutes.test.js` | CREATE | FR1/FR3/FR4/FR5/FR9/NFR2/NFR3/NFR5 route contracts, worker trigger/reviewer read+denial, webhook secret routes, traversal/SSRF/body/log bounds, project-level audit. |
| `backend/src/__tests__/jenkinsClient.test.js` | CREATE | FR2/NFR2/NFR4 crumb, fixed parameters, redirects, timeouts, queue/build status mapping, redaction. |
| `backend/src/__tests__/ciIntegrationService.test.js` | CREATE | FR3/FR4/FR5/FR9/NFR4 idempotent trigger, reconcile, webhook signature/unique replay/unmatched persistence/monotonic, logs redaction, audit refs SET NULL. |
| `backend/src/__tests__/mergeService.test.js`, `autonomyGate.test.js`, `autonomyMergeActor.test.js` | MODIFY | FR6/NFR6 requiredCheck/merge_require_checks/merge_checks_required interactions, exact-SHA break/pass/pending/failure, no queue on blocked check, provider-only regression. |
| `backend/src/__tests__/ciMigration.test.js` | CREATE | FR1/NFR6 088 registration, all four tables/constraints/unique replay key, apply/rollback/re-apply real-PG test. |
| `backend/src/__tests__/integration/ciJenkins.integration.test.js` | CREATE | FR1/FR3/FR4/NFR1/NFR3/NFR4/NFR6 real-PG config/build persistence, concurrent trigger, disabled config and rollback. |
| `agent/src/main/java/com/vibecode/agent/service/CiClient.java` | CREATE | Typed backend broker client for worker retry, worker/reviewer read status/logs; no Jenkins URL/token config. |
| `agent/src/main/java/com/vibecode/agent/service/ApiService.java` | MODIFY | Add scoped broker methods used by `CiClient`; redact/bound excerpts. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` / `harness/HarnessTicketProcessor.java` / `harness/ReviewWorker.java` | MODIFY | Worker trigger/retry and worker/reviewer read status/log context with bounded redaction; reviewer remains read-only; skip cleanly when disabled. |
| `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java` | CREATE | FR7/NFR1/NFR3 MockWebServer auth/grant, disabled skip, excerpt bounds, no secret in requests/prompts. |
| `frontend/src/api/ci.ts` | CREATE | Typed project CI config/test and ticket CI build/log wrappers; native fetch via `api/client.ts`. |
| `frontend/src/components/ProjectCiPanel.vue` | CREATE | Project owner/admin config form with masked write-only token, allowed/default job, checkName, requiredCheck toggle, enabled toggle, webhook configured status/generate/rotate/clear with one-time reveal, test connection/error/loading states; member read-only state. |
| `frontend/src/views/ProjectDetail.vue` | MODIFY | Mount `ProjectCiPanel` with authorized state; keep non-authorized read-only/denied state. |
| `frontend/src/api/generated/**`, `backend/src/api/openapi-generated.json` | MODIFY | Regenerate API spec/client for CI routes and contracts. |
| `frontend/src/__tests__/projectCiPanel.test.ts` | CREATE | FR8/NFR1/NFR3 config/test/save/delete, requiredCheck, masked token, webhook one-time reveal/rotation/clear, permission states, API payload and error handling. |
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
  drops CI config/build/audit/webhook-delivery tables; project repository/check
  data untouched.
- Feature flag `CI_INTEGRATION_ENABLED` defaults `false`; off means no triggers,
  no Jenkins check requirement and legacy Git-provider behavior.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + integration | `backend/src/__tests__/ciConfigService.test.js`, `ciRoutes.test.js`, `ciMigration.test.js` | CRUD, write-only token, encrypted/masked secrets, update-preserves-token, requiredCheck validation, webhook secret generate/rotate/clear one-time reveal+invalidation, test connection, 088 contracts | `cd backend && npm test -- ciConfigService.test.js ciRoutes.test.js ciMigration.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/jenkinsClient.test.js` | crumb fetch/retry, fixed parameters, path encoding, redirect refusal, timeouts, queue/build mapping, redacted errors | `cd backend && npm test -- jenkinsClient.test.js` |
| FR3 | Backend unit + integration | `backend/src/__tests__/ciIntegrationService.test.js`, `ciRoutes.test.js`, `integration/ciJenkins.integration.test.js` | auto-trigger wiring, worker retry idempotency, reviewer trigger denial, allowlist/job/SHA validation, concurrent same-SHA trigger, published-head trigger | `cd backend && npm test -- ciIntegrationService.test.js ciRoutes.test.js` + `npm run test:integration -- ciJenkins` |
| FR4 | Backend unit + integration | `backend/src/__tests__/ciIntegrationService.test.js`, `ciRoutes.test.js`, `integration/ciJenkins.integration.test.js` | poll terminal transitions, signed webhook, unique delivery replay no-op, unmatched delivery persistence/audit, stale event monotonic, missing build reconcile, pagination | `cd backend && npm test -- ciIntegrationService.test.js ciRoutes.test.js` + `npm run test:integration -- ciJenkins` |
| FR5 | Backend unit | `backend/src/__tests__/ciRoutes.test.js`, `ciIntegrationService.test.js`, `jenkinsClient.test.js` | log offset/chunk/truncation, redaction sentinel, foreign ticket/build 404, upstream error, no raw log persistence in `ci_builds`/`ci_audit_events` | `cd backend && npm test -- ciRoutes.test.js ciIntegrationService.test.js jenkinsClient.test.js` |
| FR6 | Backend unit | `backend/src/__tests__/mergeService.test.js`, `autonomyGate.test.js`, `autonomyMergeActor.test.js` | requiredCheck true/false, merge_require_checks true/false, merge_checks_required union/empty-list modes, autonomy exact-SHA missing/pending/failure/aborted/old-SHA, no queue on block, disabled/absent config provider-only | `cd backend && npm test -- mergeService.test.js autonomyGate.test.js autonomyMergeActor.test.js` |
| FR7 | Agent unit + backend | `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java`, `backend/src/__tests__/ciRoutes.test.js` | worker trigger/retry, worker/reviewer read-only status/log, reviewer trigger denied, grant denial, disabled skip, bounded redacted excerpt, no Jenkins secret in agent request/config | `cd agent && mvn -q -Dtest=CiClientTest test` + `cd backend && npm test -- ciRoutes.test.js` |
| FR8 | Frontend unit + contract | `frontend/src/__tests__/projectCiPanel.test.ts`, `frontend/src/__tests__/api-contract.test.ts` | load/edit/test/save/delete, requiredCheck/checkName, token masking/preservation, webhook configured/rotate one-time reveal/clear, permission states, validation/error, typed API contract | `cd frontend && npm test -- --run projectCiPanel.test.ts api-contract.test.ts && npm run typecheck` |
| FR9 | Backend unit | `backend/src/__tests__/ciRoutes.test.js`, `ciIntegrationService.test.js` | project-level config/test audit rows with null ticket/build, ticket/build FK SET NULL retention, trigger/transition/webhook/unmatched/log-read rows, actor/runtime identity, sentinel secret absent | `cd backend && npm test -- ciRoutes.test.js ciIntegrationService.test.js` |
| NFR1 | Backend + Agent + Frontend | `backend/src/__tests__/ciConfigService.test.js`, `ciRoutes.test.js`, `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java`, `frontend/src/__tests__/projectCiPanel.test.ts` | write-only token, one-time webhook secret reveal, immediate rotation/clear invalidation, sentinels absent from API/log/audit/agent/prompt responses | `cd backend && npm test -- ciConfigService.test.js ciRoutes.test.js` + `cd agent && mvn -q -Dtest=CiClientTest test` + `cd frontend && npm test -- --run projectCiPanel.test.ts` |
| NFR2 | Backend unit | `backend/src/__tests__/jenkinsClient.test.js`, `ciRoutes.test.js` | private/loopback/metadata URL rejection unless opt-in; userinfo/redirect/traversal/oversized response rejection; URL path encoding | `cd backend && npm test -- jenkinsClient.test.js ciRoutes.test.js` |
| NFR3 | Backend + Agent | `backend/src/__tests__/ciRoutes.test.js`, `ciIntegrationService.test.js`, `agent/src/test/java/com/vibecode/agent/service/CiClientTest.java` | cross-project/ticket denial; worker trigger vs reviewer read-only/trigger denial; wrong/revoked runtime role; arbitrary job URL rejection; missing/bad signature, no configured secret, duplicate/replayed delivery unique key; human/agent forbidden paths | `cd backend && npm test -- ciRoutes.test.js ciIntegrationService.test.js` + `cd agent && mvn -q -Dtest=CiClientTest test` |
| NFR4 | Backend unit + integration | `backend/src/__tests__/ciIntegrationService.test.js`, `integration/ciJenkins.integration.test.js` | concurrent idempotent trigger, reconciler restart/stale row, Jenkins 5xx/timeout recovery, unique delivery persistence, duplicate/out-of-order webhook, monotonic terminal state | `cd backend && npm test -- ciIntegrationService.test.js` + `npm run test:integration -- ciJenkins` |
| NFR5 | Backend unit | `backend/src/__tests__/ciRoutes.test.js`, `jenkinsClient.test.js`, `ciIntegrationService.test.js` | log chunk/offset/list/body caps, bounded reconcile batch, per-project trigger rate limit, response-size assertions | `cd backend && npm test -- ciRoutes.test.js jenkinsClient.test.js ciIntegrationService.test.js` |
| NFR6 | Backend unit + integration | `backend/src/__tests__/ciMigration.test.js`, `integration/ciJenkins.integration.test.js`, `mergeService.test.js`, `autonomyGate.test.js` | 088 apply/rollback/re-apply with four tables/unique key/nullable audit refs; flag default false; disabled config no trigger/gate change; existing merge/autonomy suites unchanged | `cd backend && npm test -- ciMigration.test.js mergeService.test.js autonomyGate.test.js` + `npm run test:integration -- ciJenkins` |

## Review record

Implementation PR #583 merged as `c9d8ae1f`; independent implementation
review rounds are recorded here.

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 1 | Independent review (PR #583) | 4 blocking: non-member project_admin could manage CI/test stored token; Jenkins crumb session cookie discarded; request timeout cleared before body reads; agent CI context ignored disabled state and fell back to wrong-SHA builds. 5 non-blocking: manager reconciliation ignored feature flag; auto-trigger fired before PR_URL and agent unconditionally retried; webhook payload lacked schema validation; generated OpenAPI client lacked parameters/bodies; frontend/backend manage-permission mismatch. | Fixed in `228a2c3e`: `assertProjectManager` now requires project membership plus owner/admin permission; `JenkinsClient` stores `Set-Cookie` session cookies for crumb requests and keeps/races the timeout through body reads; `CiClient` requires configured+enabled and exact non-blank head SHA; reconciler sweep obeys `CI_INTEGRATION_ENABLED`; auto-trigger moved to finish/reconcile with run PR URL and agent unconditional retry removed; Joi webhook schema bounds/validates payload; OpenAPI schemas/parameters/request bodies regenerated; panel uses `PROJECT_MANAGE_MEMBERS` like backend. Regression tests added for each blocking finding. | Re-reviewed |
| 2 | Independent review (PR #583) | 1 blocking: `reconcileRun` selected `run.project_id` from a CTE that did not expose `r.project_id`, breaking terminal-run reconciliation in real PostgreSQL. | Fixed in `fe83c61b`: added `r.project_id` to the `run` CTE and a unit SQL-shape assertion; verified against real PostgreSQL with `harnessRuns`, `fixQueue`, `fixQueueRequirements` and `fixRequest` integration suites (84 tests passed). | Re-reviewed; merged in PR #583 (`c9d8ae1f`) |

## Results

| Date | Implementation SHA | Verification evidence | Status |
|---|---|---|---|
| 2026-12-17 | `698ad97c` | `npm test` 235 suites / 3347 tests passed and coverage threshold passed; `npm run lint` no errors; frontend `npm test -- --run` 80 files / 783 tests passed, `npm run lint`, `npm run typecheck`, `npm run build` passed; agent `mvn test` 124 suites / 1618 tests passed; `ciJenkins.integration.test.js` passed against disposable real PostgreSQL; `node planning/check-planning.js` and `check-templates.js` passed | PR #583 in review |
| 2026-12-17 | `228a2c3e` | Review fixes verified: backend `npm test` 235 suites / 3354 tests passed and `npm run test:coverage` thresholds passed; `npm run lint` no errors; frontend `npm test -- --run` 80 files / 783 tests passed, `npm run lint`, `npm run typecheck`, `npm run build` passed; agent `mvn test` 124 suites / 1619 tests passed; `ciJenkins.integration.test.js` passed against disposable real PostgreSQL; `node planning/check-planning.js`, `check-templates.js` and `scripts/check-generated-api.sh` passed | PR #583 updated, re-review pending |
| 2026-12-17 | `fe83c61b` | Reconciliation regression verified: backend `npm test` 235 suites / 3354 tests passed and `npm run lint` no errors; real PostgreSQL integration suites `harnessRuns`, `fixQueue`, `fixQueueRequirements` and `fixRequest` passed (4 suites / 84 tests), including terminal-run reconciliation and reaper adoption paths | PR #583 updated, re-review pending |
| 2026-12-17 | `c9d8ae1f` | Merge commit for PR #583. Live validation on `planner-test` ticket #1 / PR #25 (head `94afd7bcc6de8d1d6af43e5268dd694a6b8818e0`): worker publish triggered Jenkins build #7 SUCCESS, build reconciled, review attempt approved and CI gate reported success at the exact head SHA | Merged PR #583; live Jenkins smoke passed |
