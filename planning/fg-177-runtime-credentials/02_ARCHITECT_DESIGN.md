# 02 — Design (fg-177)

> **Owns:** current-state audit, chosen design, data model, contracts,
> failure modes, security and rollout.
> **Not here:** requirements (`01`), verification matrix/results (`03`),
> status/deferrals/decisions (`00`).

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Node/runtime auth | yes | `backend/src/middleware/auth.js`, `agentNodeAuth.js`, `agentRuntimeAuth.js`, `agentRole.js`, `leaseAuth.js` | One node credential (`at_`) authenticates the host; `X-Agent-Runtime` selects any runtime owned by that node. No per-runtime secret or revocation. |
| Runtime enrollment/declaration | yes | `backend/src/api/agentNodes.js`, `backend/src/services/AgentNodeService.js`, migration 056 | `declareRuntimes` returns runtime rows; there is no runtime credential issue/rotate/revoke flow. |
| Token primitives | yes | `backend/src/services/AgentTokenService.js` | Prefix dispatch/hash lookup exists for `enr_`/`at_`/`ar_`; no `rt_` kind. |
| Audit | yes | `agent_node_auth_events` (migration 056) | No runtime-credential issue/revoke/auth-denial events. |
| Java supervisor/agent | yes | `agent/src/main/java/com/vibecode/agent/supervisor/SupervisorMain.java`, `Supervisor.java`, `service/RuntimeApi.java`, `service/ApiService.java`, `service/AgentAuthManager.java`, `AgentApp.java` | Supervisor declares runtimes and passes env; every child uses the shared node credential file plus `X-Agent-Runtime`. |
| Tests | yes | `backend/src/__tests__/agent*`, `agent/src/test/java/com/vibecode/agent/{service,supervisor,enrollment}` | Extensive node credential + header coverage; no runtime credential/migration/Java storage tests. |

**Key insight:** keep node credentials as the supervisor control plane and add
a runtime credential as a second, narrower authority for runtime-scoped routes.
The existing role/grant/project middleware already keys off `req.runtime` and
`req.node`; a runtime credential can populate those same server-side objects,
so no gate changes and no second authorization path is introduced.

## Design

### Token and data model

- Prefix `rt_` + 32 random bytes (base64url) via `AgentTokenService.generate('runtime')`.
- Table `agent_runtime_credentials` (migration 104): `id`, `runtime_id` FK
  cascade, `token_prefix`, unique `token_hash` (SHA-256), `expires_at`,
  `revoked_at`, `rotated_at`, `replaced_by_id`, `last_used_at`, `created_at`.
  Partial unique index `uq_agent_runtime_credentials_active(runtime_id) WHERE revoked_at IS NULL`
  enforces at most one active credential per runtime. Indexes on prefix,
  `(runtime_id, expires_at DESC)` and active expiry.
- Only hash/prefix/expiry metadata is stored; the raw token is returned once.
  TTL: `AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS`, default 86400, clamped 300..604800.

### API contract

| Method | Path | Auth | Response | Notes |
|---|---|---|---|---|
| POST | `/api/v1/agent-nodes/:id/runtimes/:runtimeId/credential` | node credential + `bindNode('id')` | `201 {id, runtime_id, token, token_prefix, expires_at, rotated}` | Revokes prior active credential in the same transaction, inserts replacement, links `replaced_by_id`, audits `runtime_credential.issued` without the token, `Cache-Control: no-store`. Rejects foreign runtime (`404`), stopped runtime (`409 RUNTIME_STOPPED`), revoked node (`409 NODE_REVOKED`). |
| DELETE | `/api/v1/agent-nodes/:id/runtimes/:runtimeId/credential` | node credential + `bindNode('id')` | `200 {runtime_id, revoked}` | Revokes active credential(s), audits `runtime_credential.revoked`. |
| GET | `/api/v1/agent-nodes/:id/runtimes/:runtimeId/provider-config` | runtime credential (or legacy node credential unless enforced) | existing no-store provider payload | Runtime credential path must equal its own runtime id; legacy node token remains node-bound by query. Audit records actor type/id and `auth_kind`. |
| POST | `/api/v1/agent-runtimes/:id/heartbeat` | runtime credential (or legacy node credential + header unless enforced) | existing heartbeat response | Runtime credential path must equal path id; legacy header must resolve a runtime owned by the node and match path id. |
| all runtime-scoped `verifyTokenOrAgent`/`agentAuth` routes | existing paths | runtime credential or legacy node credential + header (unless enforced) | existing responses | Runtime credential sets `_node`, `req.node`, `req.runtime`; legacy `requireNodeRuntime` and role/grant/project middleware run unchanged. |

Also revoked on: explicit DELETE, admin `PATCH /agent-runtimes/:id` with
`status='stopped'`, and `AgentNodeService.revoke` (bulk SQL inside the node
revoke transaction). Node issuance network route remains node-credential only:
a runtime token on config/declare/credential routes fails `agentNodeAuth`
(`401`).

### Backend authentication flow

1. `auth.js::authenticateAgentByApiKey` dispatches `rt_` to
   `AgentRuntimeCredentialService.authenticate`: constant-time hash match,
   revoked/expired/node-revoked checks, runtime/node mapping, `last_used_at`
   update, audit on every denial (never the token).
2. A valid result populates an agent object with `_node: true`,
   `_nodeRecord`, `_runtime`, `_runtimeCredential: true`, `id = runtime.id`,
   `project_id = runtime.current_project_id`. It passes existing role/grant
   checks and `agentProjectScope` (which keys on `_node` + runtime project).
3. Header check: `runtimeId` from `X-Agent-Runtime` is optional for a runtime
   credential; if present it must equal the credential runtime, else
   `403 RUNTIME_MISMATCH` + `auth.runtime_mismatch` audit. Route path runtime
   parameters are checked by `agentRuntimeAuth` (heartbeat `:id`,
   provider-config `:runtimeId`) with the same mismatch denial. A credential
   for runtime A cannot read runtime B provider config even on the same node.
4. Enforcement: `AgentRuntimeCredentialService.isEnforcementEnabled()` reads
   `AGENT_RUNTIME_CREDENTIALS_ENFORCE` (`1/true/yes/on`). When true,
   `enforceRuntimeCredential` rejects node access/mock credentials on
   runtime-scoped routes with `403 RUNTIME_CREDENTIAL_REQUIRED` and audit
   `auth.runtime_credential_required`. Pool lease tokens remain valid because
   they are already per-lease/runtime bound. Default false preserves legacy
   node+header clients and tests; a runtime credential is always strictly bound.
5. Failure codes: `401 UNAUTHORIZED` (forged/malformed),
   `401 RUNTIME_CREDENTIAL_EXPIRED`, `401 RUNTIME_CREDENTIAL_REVOKED`,
   `403 RUNTIME_MISMATCH`, `403 RUNTIME_CREDENTIAL_REQUIRED`,
   `403 RUNTIME_INACTIVE`/role/grant/project denials unchanged,
   `400 RUNTIME_REQUIRED` (legacy node token missing header),
   `404 RUNTIME_NOT_FOUND` (foreign runtime/node binding).

### Java supervisor/agent flow

1. `SupervisorMain` declares runtimes as before, then `RuntimeCredentialManager.sync`
   calls `RuntimeApi.issueRuntimeCredential(runtimeId)` using the node access
   token (same refresh handling as config/declare). It stores the returned
   token/expiry in `<credentials dir>/runtime-credentials/runtime-<id>.json`
   with atomic temp+move and mode 0600. If `AGENT_RUNTIME_CREDENTIAL_DIR` is
   unset, the directory is a sibling of `AGENT_CREDENTIALS_FILE`; no path means
   skip (unit tests/legacy). `AGENT_RUNTIME_CREDENTIALS_ENABLED=false` disables.
2. Sync skips a file whose runtime id matches and whose expiry is beyond the
   refresh margin (default 600s, `AGENT_RUNTIME_CREDENTIAL_REFRESH_MARGIN_SECONDS`);
   otherwise it rotates. It deletes files for suspended/stopped/denied
   sections (on boot, each tick and SIGHUP) and when
   `AGENT_RUNTIME_CREDENTIALS_ENABLED=false` (rollback kill switch), so a
   resumed/re-enabled runtime must issue a fresh credential. Issuance failures
   are logged without secrets and do not crash the supervisor; the child falls
   back to the legacy path when no file is passed.
3. `Supervisor.buildEnvironment` passes only `AGENT_RUNTIME_CREDENTIAL_FILE`
   (when the file exists and runtime credentials are enabled) plus non-secret
   `AGENT_NODE_ID`; never the token. It omits `AGENT_CREDENTIALS_FILE` for a
   runtime-credential child, and `childEnvironment` strips any inherited
   credential-file env. Disabled rollback/no-file fallback passes
   `AGENT_CREDENTIALS_FILE` explicitly and no runtime file. `AgentConfig` reads
   both and ignores a stale runtime path when the kill switch is off.
4. `ApiService` (when a path is configured and enabled) reads the fresh file
   before each request, checks its runtime id matches `AGENT_RUNTIME_ID`,
   registers the token with `RedactionRegistry`, and sends it as `X-API-Key`
   without `X-Agent-Runtime` or a node `AgentAuthManager`. On 401 it reloads
   the file and retries once; a terminal 401 deletes the local file so the
   supervisor reissues on its next sync, and it never falls back to the node
   token when the runtime file is configured. Missing or mismatched files
   throw (fail closed). Without a file path (or with the kill switch off) it
   keeps the existing node credential + header and refresh behavior.
   `PlanningDocFetcher` omits the header when using a runtime credential.
   `RuntimeApi` remains the node-authenticated control-plane client used by the
   supervisor.

### Migration and rollout

Migration `104_runtime_credentials.sql` is additive and registered after
`107_portfolio_attention_state.sql`; rollback drops only its indexes/table. Credential
rows are retained for rotation/audit history and cascade-delete with the
runtime; a scheduled purge of expired/revoked rows is deferred to D5. Rollout:
apply migration → deploy backend (flag default off accepts `rt_` and legacy
`at_`+header) → deploy agent (supervisor issues/stores files; children use them)
→ verify runtime credentials in use/audit → optionally set
`AGENT_RUNTIME_CREDENTIALS_ENFORCE=true` → rollback by unsetting the flag and
`AGENT_RUNTIME_CREDENTIALS_ENABLED=false` (existing runtime files are removed
and ignored; children use node credentials), then revert code/apply rollback
SQL.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Forged or malformed runtime token | random `rt_` value | `authenticate` invalid | 401, audit `auth.runtime_credential_invalid`; service/route tests | None |
| Expired runtime credential | TTL passed / supervisor gap | `authenticate` expired | 401 `RUNTIME_CREDENTIAL_EXPIRED`, audit; supervisor refresh margin; integration expiry test | Restart supervisor or restore rotation; renew |
| Revoked credential | explicit DELETE, runtime stop, node revoke | `authenticate` revoked | 401 `RUNTIME_CREDENTIAL_REVOKED`, audit; revocation tests; supervisor invalidates stopped/suspended files and child deletes on terminal 401 so resume/respawn reissues | Issue a new credential if runtime should run |
| Runtime impersonation | credential runtime A + header/path runtime B | mismatch check | 403 `RUNTIME_MISMATCH`, audit, no handler call; route/integration tests | None |
| Cross-project request | runtime project A requests ticket B | `agentProjectScope` | 403 `FORBIDDEN` before handler; integration test | None |
| Node-only call under enforcement | node token + header on runtime route | `enforceRuntimeCredential` | 403 `RUNTIME_CREDENTIAL_REQUIRED`, audit; node config still works; route/integration tests | Deploy/upgrade agent to runtime credentials or disable enforcement |
| Runtime token used as control plane | `rt_` on config/declare/credential routes | `agentNodeAuth` hash/kind check | 401; integration config test | None |
| Rotation race with live child | supervisor rotates while request in flight | child gets 401 | child reloads shared 0600 file and retries once; manager/store/API tests; D3 keeps immediate revoke | None |
| Lost/malformed credential file | volume loss/corruption | child load/parse error | fail closed (no node fallback); supervisor replaces unreadable file on next tick; tests | Restore volume or let supervisor refresh |
| Supervisor issuance fails (older backend/outage) | 404/5xx on credential route | manager logs warning without secret | non-fatal; child keeps legacy path (unless backend enforces, then child fails closed); manager test | Upgrade backend / restore; use node path if allowed |
| Rollback with pre-existing credential files | kill switch off while runtime files exist | disabled sync/existing-file check | sync removes stale files, supervisor omits runtime env and passes node credentials, child ignores stale runtime env; manager/config/supervisor tests | Restart supervisor/children after flipping the flag |
| Host-local node credential read | compromised child with same uid/filesystem | review/D4 | child env omits `AGENT_CREDENTIALS_FILE` and runtime token cannot mint sibling credentials; true filesystem/uid isolation deferred D4 | Isolate supervisor/child mounts/uids per D4 |
| Secret leak attempt | token in logs/argv/prompts | review/tests | token only in response body to supervisor and 0600 file; `toString` redacts; RedactionRegistry registration; no audit/env/argv token; tests | Rotate/revoke credential |
| Migration skipped/failed | old DB or partial deploy | migration ledger/apply failure | additive forward/rollback real-PG tests; deploy applies migration before code | Apply 104 or rollback code + rollback SQL |
| Enforcement breaks legacy fleet | flag on before agent upgrade | 403 `RUNTIME_CREDENTIAL_REQUIRED` | default off; rollback flag; documented staged rollout | Set flag off, upgrade agents, re-enable |

## Security considerations

- **Authentication:** node credentials remain for supervisor control plane;
  runtime credentials authenticate one runtime by hash lookup with constant-time
  comparison. The raw secret is 256-bit random with a distinct `rt_` prefix.
- **Authorization:** unchanged deny-by-default role/grant/project middleware;
  runtime credentials set the same server-side `req.runtime`/`req.node` objects
  as node credentials and cannot assert another runtime id, node, role, project
  or grant. Provider-config is bound to the credential runtime. Node revoke,
  runtime stop and explicit revoke are immediate. No review/merge/autonomy/QA/
  security gate is modified or weakened.
- **Secrets:** hash/prefix only in DB; secret returned once with `no-store`;
  never in audit metadata, logs, prompts, argv or child env (path only). File
  mode 0600, atomic write, no temp leftovers; Java `toString`/redaction and
  `RedactionRegistry` registration; unit/integration assertions scan query
  params/audit/file modes. Runtime-credential children do not receive
  `AGENT_CREDENTIALS_FILE` and do not load a node credential manager, so a
  compromised runtime cannot mint sibling credentials through the runtime
  protocol or inherited env. Residual: the supervisor and children still share
  one uid and credentials volume, so a child with filesystem access could read
  the node credential path if it locates it; that host-local boundary is D4.
  Credential rows are retained with runtime cascade delete; scheduled purge is
  D5.
- **Expiry/rotation:** bounded TTL (300..604800s, default 24h), single active
  credential per runtime via partial unique index, rotation in one transaction,
  child reload-on-401. A stolen old credential stops working at rotation/expiry
  or revocation.
- **Audit:** issue/revoke and denial events in `agent_node_auth_events` with
  actor type/id; provider-config read audit records runtime vs node auth kind.
- **Input/abuse:** path/node binding prevents existence leak (`404` foreign
  runtime); runtime ids validated/normalized; TTL clamped; no new external
  service, cloud KMS or plugin; rate limiting for issuance is D2.

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Auth middleware ordering | Enforcement/mismatch checks could be bypassed or break legacy routes | Route tests for runtime token no-header, header/path mismatch, expired/revoked, node enforcement, legacy default; check `verifyTokenOrAgent`/`agentAuth`/`agentNodeAuth` ordering |
| Runtime binding | A runtime token for A could access B on same node | Provider-config mismatch, heartbeat path mismatch, `selfAgentOnly`, cross-project tests |
| Secret handling | Token could be stored/logged/returned more than once | Inspect insert params/audit/file modes/toString/child env; service/store/manager tests |
| Revocation | Node revoke/stop/rotate might leave old token valid or stale local file crash-loop | Rotation, explicit revoke, runtime stop path, node revoke integration tests; stop/resume and revoke+sync invalidation tests |
| Java rotation/reload | Child might keep stale token, reuse stale file on rollback, or fall back to node token | ApiService 401 rotation/terminal invalidation and missing/mismatched fail-closed tests; disabled rollback with pre-existing file; supervisor manager sync/invalidate tests; `git diff` env/argv |
| Child isolation | Child could inherit node credential env or mint sibling credentials | Supervisor env/childEnvironment tests (no `AGENT_CREDENTIALS_FILE`, no token), runtime-only child config/provider tests; D4 records residual same-uid filesystem risk |
| Migration | Rollback must not touch existing fleet tables | Real-PG apply/rollback transaction test and disposable apply/rollback run |
