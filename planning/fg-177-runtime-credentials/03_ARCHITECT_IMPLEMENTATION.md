# 03 — Implementation (fg-177)

## Plan

1. **Migration + token kind + credential service** — additive 104 table/indexes/
   rollback, `rt_` token kind, issuance/rotation/revocation/authentication with
   bounded TTL/hash-only storage/audit — verify targeted service tests.
2. **Auth middleware + routes + enforcement** — decide runtime identity from
   `rt_` credentials, reject mismatches/cross-project/expired/revoked,
   opt-in `AGENT_RUNTIME_CREDENTIALS_ENFORCE`, provider-config/heartbeat
   binding, revocation hooks, OpenAPI/generated client — verify route tests.
3. **Java supervisor/agent** — control-plane issuance, 0600 file store and
   refresh, child file env path, ApiService runtime credential/reload/fail-closed,
   legacy fallback — verify Java tests.
4. **Real PostgreSQL integration + disposable migration check + docs** — apply/
   rollback real PG, full suites, planning suite/index checks, PR.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/104_runtime_credentials.sql` | CREATE | `agent_runtime_credentials` table, active-runtime unique partial index, prefix/runtime/expiry indexes. |
| `backend/src/migrations/104_runtime_credentials_rollback.sql` | CREATE | Drop only the fg-177 indexes/table. |
| `backend/src/migrations/apply.js` | MODIFY | Register 104 after 107 in array order. |
| `backend/src/services/AgentTokenService.js` | MODIFY | Add `runtime` → `rt_` prefix/kind dispatch. |
| `backend/src/services/AgentRuntimeCredentialService.js` | CREATE | Issue/rotate/revoke/authenticate runtime credentials; TTL clamp, hash/prefix storage, audit, revocation helpers. |
| `backend/src/services/AgentNodeService.js` | MODIFY | Revoke runtime credentials inside node revoke transaction. |
| `backend/src/middleware/auth.js` | MODIFY | `rt_` authentication branch, runtime mismatch/enforcement helpers, runtime credential failure codes. |
| `backend/src/middleware/agentNodeAuth.js` | MODIFY | Runtime-or-node auth for runtime routes; node-only auth preserved for control-plane routes. |
| `backend/src/middleware/agentRuntimeAuth.js` | MODIFY | Bind runtime header/path to the authenticated runtime for runtime credential and legacy node requests; mismatch audit/`403`. |
| `backend/src/api/agentNodes.js` | MODIFY | POST/DELETE credential routes, provider-config/heartbeat runtime binding, runtime-stop revocation, OpenAPI JSDoc. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated spec for credential routes/heartbeat security. |
| `frontend/src/api/generated/index.ts`, `services/AgentNodesService.ts` | MODIFY/CREATE | Regenerated client for new routes. |
| `agent/src/main/java/com/vibecode/agent/service/RuntimeCredentialStore.java` | CREATE | Atomic 0600 per-runtime credential file, safe path validation, redacted record/toString. |
| `agent/src/main/java/com/vibecode/agent/supervisor/RuntimeCredentialManager.java` | CREATE | Sync/refresh/rotate per-runtime files from `RuntimeApi`, env directory/kill switch, non-fatal failures. |
| `agent/src/main/java/com/vibecode/agent/service/RuntimeApi.java` | MODIFY | `issueRuntimeCredential` control-plane call via node credential; redacted result. |
| `agent/src/main/java/com/vibecode/agent/config/AgentConfig.java` | MODIFY | Read `AGENT_RUNTIME_CREDENTIAL_FILE` (path only) and `AGENT_RUNTIME_CREDENTIALS_ENABLED`; runtime-only child needs no node credential file; disabled ignores stale path. |
| `agent/src/main/java/com/vibecode/agent/service/ApiService.java` | MODIFY | Use/reload runtime credential file without shared header or node auth manager; fail closed; retry once on 401; invalidate file on terminal 401; legacy path unchanged. |
| `agent/src/main/java/com/vibecode/agent/harness/PlanningDocFetcher.java` | MODIFY | Omit `X-Agent-Runtime` when using a runtime credential. |
| `agent/src/main/java/com/vibecode/agent/supervisor/Supervisor.java` | MODIFY | Pass `AGENT_RUNTIME_CREDENTIAL_FILE` + `AGENT_NODE_ID` only for runtime children (no `AGENT_CREDENTIALS_FILE`); rollback passes node path; scrub inherited credential env. |
| `agent/src/main/java/com/vibecode/agent/supervisor/SupervisorMain.java` | MODIFY | Sync runtime credentials after declaration/reload/declaration tick; invalidate suspended/stopped runtimes so resume reissues. |
| `backend/src/__tests__/agentRuntimeCredentials.test.js` | CREATE | Service TTL/issue/rotate/revoke/auth/denial/audit/no-secret tests. |
| `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js` | CREATE | Route issuance/revoke, runtime auth/mismatch/expired/revoked/cross-project, enforcement, legacy compatibility tests. |
| `backend/src/__tests__/integration/runtimeCredentials.integration.test.js` | CREATE | Real-PG issuance/rotation/heartbeat/provider-config/enforcement/revocation/node-revoke and migration rollback/apply tests. |
| `agent/src/test/java/com/vibecode/agent/service/RuntimeCredentialStoreTest.java` | CREATE | 0600/atomic/redaction/malformed/refresh tests. |
| `agent/src/test/java/com/vibecode/agent/supervisor/RuntimeCredentialManagerTest.java` | CREATE | Sync/skip/rotate/failure/disabled stale-file cleanup/revoke+invalidate+resume reissue/dir/file-path tests. |
| `agent/src/test/java/com/vibecode/agent/service/RuntimeApiTest.java` | MODIFY | Runtime credential issuance contract/redaction test plus existing node tests. |
| `agent/src/test/java/com/vibecode/agent/service/ApiServiceRuntimeCredentialTest.java` | CREATE | Runtime credential header/reload/terminal-401 invalidation/missing/mismatch/legacy/heartbeat/provider-without-node-auth tests. |
| `agent/src/test/java/com/vibecode/agent/config/RuntimeCredentialEnvProbe.java` | CREATE | Subprocess probe for runtime-only vs disabled-stale env parsing. |
| `planning/fg-177-runtime-credentials/` | CREATE | Full planning suite (00–03). |
| `planning/DONE/fg-54-agent-fleet/00_ARCHITECT_CHECKLIST.md` | MODIFY | Link D2 to fg-177. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-177 row/label. |
| `.env.example`, `AGENTS.md` | MODIFY | Document enforcement/TTL/agent credential env and behavior. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/API/integration | `backend/src/__tests__/agentRuntimeCredentials.test.js`, `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js`, `backend/src/__tests__/integration/runtimeCredentials.integration.test.js` | issue/rotate/revoke/node-revoke/stopped/foreign; secret returned once, hash/prefix stored; control routes node-bound; admin stop revoke + resume reissue | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentials.test.js src/__tests__/agentRuntimeCredentialRoutes.test.js` + `cd backend && npm run test:integration -- --runInBand src/__tests__/integration/runtimeCredentials.integration.test.js` |
| FR2 | Backend unit/API/integration | `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js`, `backend/src/__tests__/integration/runtimeCredentials.integration.test.js` | runtime identity without header; header/path mismatch; provider-config/heartbeat binding; cross-project; node control route rejects `rt_` | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentialRoutes.test.js` + `cd backend && npm run test:integration -- --runInBand src/__tests__/integration/runtimeCredentials.integration.test.js` |
| FR3 | Backend API/integration | `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js`, `backend/src/__tests__/integration/runtimeCredentials.integration.test.js` | default legacy node+header; enforcement rejects node/mock on runtime routes with `RUNTIME_CREDENTIAL_REQUIRED`; runtime credential works; node config stays node-only | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentialRoutes.test.js` + `cd backend && npm run test:integration -- --runInBand src/__tests__/integration/runtimeCredentials.integration.test.js` |
| FR4 | Backend unit/integration | `backend/src/__tests__/agentRuntimeCredentials.test.js`, `backend/src/__tests__/integration/runtimeCredentials.integration.test.js` | TTL clamp; forged/malformed/expired/revoked/node-revoked rejected with audit; last_used_at update | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentials.test.js src/__tests__/agentRuntimeCredentialRoutes.test.js` + `cd backend && npm run test:integration -- --runInBand src/__tests__/integration/runtimeCredentials.integration.test.js` |
| FR5 | Agent | `agent/src/test/java/com/vibecode/agent/service/RuntimeApiTest.java`, `agent/src/test/java/com/vibecode/agent/service/RuntimeCredentialStoreTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/RuntimeCredentialManagerTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/SupervisorReconcileTest.java` | issuance route/parse/redaction; 0600 atomic file; sync skip/rotate/failure/disabled stale-file cleanup/revoke+invalidate+resume; child env isolation/rollback | `cd agent && mvn -B -q test` |
| FR6 | Agent | `agent/src/test/java/com/vibecode/agent/service/ApiServiceRuntimeCredentialTest.java`, `agent/src/test/java/com/vibecode/agent/service/RuntimeApiTest.java`, `agent/src/test/java/com/vibecode/agent/config/AgentConfigTest.java` | runtime token without header; 401 reload/terminal invalidate; missing/mismatch fail closed; disabled stale env; legacy node+header; heartbeat; provider without node manager | `cd agent && mvn -B -q test` |
| FR7 | Backend integration | `backend/src/__tests__/integration/runtimeCredentials.integration.test.js` | real-PG rollback removes only fg-177 table/indexes; forward re-creates; disposable apply/rollback recorded in Results | `cd backend && npm run test:integration -- --runInBand src/__tests__/integration/runtimeCredentials.integration.test.js` |
| NFR1 | Backend unit/API/Agent | `backend/src/__tests__/agentRuntimeCredentials.test.js`, `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js`, `agent/src/test/java/com/vibecode/agent/service/RuntimeCredentialStoreTest.java`, `agent/src/test/java/com/vibecode/agent/service/ApiServiceRuntimeCredentialTest.java` | no token in DB params/audit/file temp/toString; 0600; redaction; no-store | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentials.test.js src/__tests__/agentRuntimeCredentialRoutes.test.js` |
| NFR2 | Backend unit/API/Agent | `backend/src/__tests__/agentRuntimeCredentials.test.js`, `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js`, `agent/src/test/java/com/vibecode/agent/service/ApiServiceRuntimeCredentialTest.java` | audit denial/mismatch/enforcement; no node fallback on configured runtime credential; existing role/grant gates unchanged | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentialRoutes.test.js src/__tests__/agentRuntimeCredentials.test.js` |
| NFR3 | Backend/Agent regression | `backend/src/__tests__/agentRuntimeCredentials.test.js`, `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js`, `agent/src/test/java/com/vibecode/agent/service/ApiServiceRuntimeCredentialTest.java` | default flag off legacy tests; flags disable; migration rollback; no existing table change | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentials.test.js src/__tests__/agentRuntimeCredentialRoutes.test.js` |
| NFR4 | Process/contracts | `backend/src/__tests__/agentRuntimeCredentialRoutes.test.js`, `backend/src/__tests__/integration/runtimeCredentials.integration.test.js`, `backend/src/__tests__/agentRuntimeCredentials.test.js` | OpenAPI/generated client refreshed; matrix/traceability/planning checks pass | `cd backend && npx jest --runInBand src/__tests__/agentRuntimeCredentials.test.js src/__tests__/agentRuntimeCredentialRoutes.test.js` + `cd backend && npm run test:integration -- --runInBand src/__tests__/integration/runtimeCredentials.integration.test.js` + `node planning/check-planning.js` + `node planning/check-templates.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-check, planning/CI checks and PR #665 | none blocking; independent read-only review pending in PR #665 | `git diff --check`, full suites, migration and matrix checks recorded below; PR left unmerged for human/reviewer | pending in PR #665 |
| 1 | Independent read-only review of PR #665 | High: rollback kill switch left existing credential files while children/supervisor still used them; High: admin stop/revoke left runtime crash-looping until TTL because sync skipped a future-expiry file; High: child received `AGENT_CREDENTIALS_FILE` and shared credentials volume/uid, allowing node-credential read/sibling mint; nonblocking: malformed `rt_` shape not audited invalid, matrix commands did not run real-PG integration, credential-row retention undocumented. | Fixed in `35e8665a`: disabled sync deletes/ignores stale files and children ignore stale runtime env + use node credentials; supervisor invalidates stopped/suspended runtimes and children delete local files on terminal 401 so resume/respawn reissues; runtime-credential children omit `AGENT_CREDENTIALS_FILE`/node auth manager, receive runtime file + non-secret `AGENT_NODE_ID` (D4 records residual same-uid filesystem boundary, docs narrowed); malformed `rt_` audited; matrix runs real-PG integration (verify-matrix allows `npm run test:integration -- ...`); D5 documents row retention/cleanup. Regression tests added backend/agent/matrix/real-PG. | fixes committed; re-review pending in PR #665 |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `2fdd9010` | Backend: new `agentRuntimeCredentials.test.js` 10 tests + `agentRuntimeCredentialRoutes.test.js` 12 tests; full `npm test -- --runInBand` 295 suites / 3944 tests; backend lint 0 errors. Real-PG integration `integration/runtimeCredentials.integration.test.js` 6/6 on disposable pg17 (apply/rollback/rotate/heartbeat/provider-config/enforcement/revoke/node-revoke). Migration 104: `apply.js` on fresh disposable DB applied and recorded; rollback SQL removed the table; forward SQL re-applied 6 indexes. Frontend `npm test -- --run` 94 files / 908 tests, typecheck and lint clean; OpenAPI/generated client refreshed. Agent: targeted runtime-credential tests 17/17; full `mvn -B -q test` 1787 tests / 0 failures / 0 errors / 10 skipped. Planning: `check-planning.js`, `check-templates.js`, `verify-matrix.js --suite fg-177-runtime-credentials` 11/11 passed; `git diff --check` clean; full `bash scripts/verify-local.sh` passed (coverage thresholds included). | PR #665 opened unmerged; tests passed |
| 2026-12-30 | `35e8665a` | Round 1 fixes: backend targeted `agentRuntimeCredentials.test.js` + `agentRuntimeCredentialRoutes.test.js` 23/23; full backend `npm test -- --runInBand` 295 suites / 3945 tests passed, lint 0 errors (39 pre-existing warnings). Real-PG integration on disposable `pgvector/pgvector:pg17` (port 55434): full `npm run test:integration` 50 passed / 1 skipped suites (377 tests), `runtimeCredentials.integration.test.js` 7/7 including admin stop/resume and migration rollback/apply. Agent targeted runtime-credential/config/supervisor tests passed; full `mvn -B -q test` 1795 tests / 0 failures / 0 errors / 10 skipped. Planning: `node --test planning/verify-matrix.test.js` 17/17; `check-planning.js`, `check-templates.js` and `check-claims.js` passed (0 failures/warnings); planning check test bundle 70/70 passed; `verify-matrix.js --suite fg-177-runtime-credentials` 11/11 requirements and 18/18 commands passed (unit + real-PG integration + agent + planning); `check-generated-api.sh` up to date, `check-credential-hygiene.sh` clean, `verify-local-agent.test.sh` 30/30; frontend `api-contract.test.ts` 45/45; `git diff --check` clean. | Round 1 blocking findings fixed; PR #665 updated, unmerged |
| 2026-12-31 | `35e8665a` (rebased) | Rebased onto `master` after #661/#662/#663/#664; `apply.js` conflict resolved with migration 104 registered after 107; generated API artifacts check passed; `bash scripts/verify-local.sh --quick` passed (backend 322 suites / 4210 tests, frontend 107 files / 996 tests, contract 49, planning checks, credential hygiene, agent gate tests 30); agent `mvn -B -q test` passed; real-PG `runtimeCredentials.integration.test.js` 7/7 on disposable pg17 after full migration apply; `git diff --check` clean | PR #665 rebased, unmerged |
