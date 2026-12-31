# 01 — Requirements (fg-177)

## Problem

The fg-54 fleet gives each host one node credential (`at_…`) and authenticates
every child runtime by combining that shared credential with the
client-supplied `X-Agent-Runtime` header. A sibling runtime, or anyone holding
the node token, can name any runtime on the host. The runtime role/grant and
project checks still run, but the caller chooses which runtime identity the
backend believes it is. This makes runtime isolation within a host weaker than
the role/grant model implies and leaves no bounded, independently revocable
credential for a compromised child.

## Goals and non-goals

**Goals:** address fg-54 D2 with backend-issued, hashed, expiring per-runtime
credentials; bind runtime-scoped routes to the credential's exact runtime;
provide secure issuance/rotation/revocation integrated with declaration and
node revocation; add an opt-in enforcement flag with legacy rollback; update
the Java supervisor/agent to obtain, store (0600) and send runtime credentials
without secrets in logs/prompts/argv, scrub the node credential file from
runtime-credential children, and recover from revoked/stale files on stop,
resume and terminal 401; cover migration 104 apply/rollback and all layers
with regression tests. True host-local filesystem/uid isolation of the
supervisor node credential from a same-uid child is deferred to D4.

**Non-goals:** removing node credential control-plane authority; changing role
or grant semantics, review/merge/autonomy/QA/security gates, provider-registry
secrets, pool lease tokens, or frontend product UI (admin visibility is D1);
per-request online introspection; cloud KMS/plugins; scheduled credential-row
retention purge (D5).

Out of scope: see `00` → Deferred register.

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The backend issues a per-runtime credential only to the owning node credential. The route validates the runtime belongs to the node and is not stopped/revoked, returns the secret once with `Cache-Control: no-store`, stores only a hash/prefix/expiry, and rotation revokes the prior active credential in the same transaction with `replaced_by_id`. Explicit revoke, runtime stop and node revoke also invalidate active credentials. | Service/route/integration tests: issue/rotate/revoke flow, one-time secret absent from DB/audit, foreign/stopped/revoked-node rejection (`404`/`409`), old token rejected after rotation/revoke/node revoke. |
| FR2 | A runtime-scoped request authenticated with a runtime credential is bound to that exact runtime without needing `X-Agent-Runtime`; a mismatched `X-Agent-Runtime` header or runtime path parameter, another runtime's credential, another node's runtime or another project's resource is rejected. Role/grant and project-scope enforcement stays in force. | Route/integration tests: no-header pickup/provider-config/heartbeat succeeds as that runtime; forged/mismatched header or path rejected `403 RUNTIME_MISMATCH`; cross-project rejected `403`; runtime credential rejected on node control routes `401`. |
| FR3 | `AGENT_RUNTIME_CREDENTIALS_ENFORCE=false` (default) preserves legacy node credential + header requests; when `true`, runtime-scoped routes reject node credentials (and legacy mock keys) with `403 RUNTIME_CREDENTIAL_REQUIRED` while runtime credentials continue to work. Node control-plane routes remain node-only. | Route/integration tests: legacy pickup/provider-config/heartbeat still works by default; enforced node+header pickup/provider-config/heartbeat return `403 RUNTIME_CREDENTIAL_REQUIRED` with audit; runtime credential works while enforced; node config route still works with node token. |
| FR4 | Runtime credentials have bounded expiry (`AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS`, default 86400, clamped 300..604800) and expired/revoked/unknown credentials are rejected with distinct `401` codes (`RUNTIME_CREDENTIAL_EXPIRED`, `RUNTIME_CREDENTIAL_REVOKED`, `UNAUTHORIZED`) and audited without the secret. | Unit/integration tests: TTL clamp/default; expired, revoked, node-revoked and malformed/forged credentials rejected and audit events written; valid credential updates `last_used_at`. |
| FR5 | The Java supervisor obtains a runtime credential after declaration via the node control route, stores it atomically in a 0600 per-runtime file, refreshes/rotates near expiry or when malformed/mismatched, passes only the file path (`AGENT_RUNTIME_CREDENTIAL_FILE`) to the child, never logs/prints the token, and tolerates issuance failure by leaving the legacy path rather than crashing. It invalidates local files for suspended/stopped runtimes and on explicit invalidation so resume/revoke+sync reissues even with a future expiry. `AGENT_RUNTIME_CREDENTIALS_ENABLED=false` disables issuance, removes pre-existing credential files and makes children take the legacy node-credential path without `AGENT_RUNTIME_CREDENTIAL_FILE`; a runtime-credential child's env omits `AGENT_CREDENTIALS_FILE` and receives only `AGENT_RUNTIME_CREDENTIAL_FILE` + non-secret `AGENT_NODE_ID`. | Java unit tests: RuntimeApi credential route/parse/redacted `toString`; RuntimeCredentialStore 0600/atomic/redaction/invalidate; RuntimeCredentialManager fresh skip, near-expiry/mismatch rotation, disabled pre-existing-file cleanup, revoke/stop invalidation+reissue, failed issuance non-fatal, existing-file path resolution; Supervisor env isolation/rollback tests. |
| FR6 | The Java agent sends the runtime credential on runtime-scoped calls (API client including provider config and heartbeat) without the shared runtime header, reloads the rotated file once after a 401 without falling back to the node token, fails closed if the file is missing or bound to another runtime, and deletes the local file after a terminal 401 so the supervisor reissues. A runtime-credential child needs no node credential manager/file. `AGENT_RUNTIME_CREDENTIALS_ENABLED=false` ignores a stale runtime file path and uses node credentials. Existing node-credential tests keep working when no file is configured. | Java HTTP/config tests: runtime token used and header absent; 401 reload/retry; terminal 401 invalidates; missing/mismatched file throws without falling back to node token; provider config with no node auth manager; disabled stale env ignored; legacy node+header path unchanged without a file; heartbeat uses runtime credential. |
| FR7 | Migration `104_runtime_credentials.sql` is additive, creates the hashed credential table/indexes and has a rollback that removes only its objects; it is registered in `apply.js` in array order and verified on real PostgreSQL apply/rollback/re-apply. | Real-PG integration test applies rollback/forward in a transaction and asserts table/index presence; disposable Postgres apply/rollback run recorded in `03`. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Secrets never leak: only SHA-256 hash and prefix are stored; the raw token is returned once, redacted in `Credential.toString()`/`IssuedRuntimeCredential.toString()`, excluded from logs/audit/process args and child env (file path only), and child credentials are registered with `RedactionRegistry`. No temp files remain. | Service/store/manager/API tests assert token not in DB insert/audit/metadata/file temp/toString and file mode 0600; integration asserts raw token not stored. |
| NFR2 | Fail closed and audited: invalid/expired/revoked/mismatch/enforcement denials are audited; a configured-but-unreadable/mismatched child credential never falls back to the shared node credential; existing role/grant/project, review/merge/autonomy/QA/security gates are unchanged. | Unit/route/Java tests assert audit events, error codes, no fallback, and existing enforcement suites stay green. |
| NFR3 | Backward compatibility and rollback: default enforcement is off and existing backend node-credential tests and Java node-credential tests pass; enforcement/agent flags can be turned off; rollback SQL is safe and reversible; migration 104 does not alter existing tables. | Full backend/agent suites; route test legacy default; integration rollback; `03` Results. |
| NFR4 | Contracts and traceability stay current: OpenAPI/generated client artifacts are regenerated for changed routes, each requirement has a matrix row and passing evidence, and planning/matrix checks pass. | `03` matrix commands, `node planning/check-planning.js`, `node planning/check-templates.js`, `node planning/verify-matrix.js --suite fg-177-runtime-credentials`, generated artifacts diff. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The node credential remains the supervisor control-plane credential; existing tests and deployments rely on node credential + header until enforcement is enabled. | Default enforcement would break existing callers and tests. | Default `AGENT_RUNTIME_CREDENTIALS_ENFORCE=false`; legacy regression tests pass. |
| A2 | The supervisor and children share a writable persistent credentials volume (agent uid 100) and can atomically replace a sibling per-runtime file with mode 0600; this same uid/volume does not isolate the node credential from a same-uid child filesystem read (D4). | Credential files cannot be written or shared; children fall back or fail closed. Residual node-credential read requires D4 host isolation. | Existing `AGENT_CREDENTIALS_FILE` volume contract; `RuntimeCredentialStore` atomic temp+move + 0600 tests; `AGENT_RUNTIME_CREDENTIAL_DIR` override; child env scrubbing tests; D4. |
| A3 | Declaration returns stable runtime ids and a node-authenticated control route can issue/rotate the credential for that id. | The supervisor cannot map section → runtime credential. | Existing `declareRuntimes` response rows carry ids; supervisor maps section ids before sync; integration route test. |
| A4 | Runtime credentials can reuse the existing `X-API-Key` header with a distinct `rt_` prefix and the existing `agent_node_auth_events` audit table; no new permission code is needed. | Auth dispatch or permission model must change. | `AgentTokenService` prefix dispatch, `auth.js` runtime branch, audit tests. |
| A5 | A runtime has at most one active credential; rotation revokes immediately and a child reloads the shared file on next request/after 401. | Concurrent in-flight requests with the old token during rotation get 401 and retry once; long-lived non-retrying clients need D3 overlap. | `uq_agent_runtime_credentials_active`, rotation tests, child 401 reload test; D3 deferred. |

## Change impact

| Area | Impact |
|---|---|
| API | New node-authenticated `POST`/`DELETE /api/v1/agent-nodes/:id/runtimes/:runtimeId/credential`; provider-config and heartbeat accept runtime credentials (and legacy node credentials unless enforced); runtime-scoped `verifyTokenOrAgent` routes accept `rt_` credentials and enforce mismatch/enforcement rules. OpenAPI and generated client regenerated. |
| DB | Additive migration 104 (`agent_runtime_credentials` + unique active index + lookup/expiry indexes) and rollback; registered in `apply.js` after 107. No existing table/column change. |
| Frontend | Generated API artifacts only (`AgentNodesService.ts`, index export); no product UI (D1). |
| Agent | `RuntimeApi.issueRuntimeCredential`, `RuntimeCredentialStore`, `RuntimeCredentialManager` sync/invalidate/suspended cleanup, `AgentConfig` credential-file + kill-switch env, `SupervisorMain` sync/rotation/stop invalidation, `Supervisor` child env isolation, `ApiService` runtime-credential injection/reload/terminal-401 invalidation, `AgentApp` runtime-only boot, `PlanningDocFetcher` header omission; node-credential fallback preserved when disabled/no file. |
| Permissions | No new permission codes; runtime credential inherits the runtime's role/grant/project checks. Node control-plane authority remains node-credential only. |
| Jobs / deployment | Supervisor reconciliation ticks refresh credentials near expiry; env knobs `AGENT_RUNTIME_CREDENTIALS_ENFORCE`, `AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS`, `AGENT_RUNTIME_CREDENTIAL_DIR`, `AGENT_RUNTIME_CREDENTIALS_ENABLED`, `AGENT_RUNTIME_CREDENTIAL_REFRESH_MARGIN_SECONDS`; no new service. |
| Downstream | Addresses `fg-54` D2; preserves fg-54 role/grant/runtime claims, fg-155 pool leases, fg-33 harness runs, fg-31 review, fg-36 merge and fg-45/fg-51 gates. Not a prerequisite for other planned suites. |
| Rollback | Set `AGENT_RUNTIME_CREDENTIALS_ENFORCE=false` (or unset) and `AGENT_RUNTIME_CREDENTIALS_ENABLED=false`; the supervisor clears/ignores pre-existing runtime credential files and children take the legacy node credential + header path; optionally apply `104_runtime_credentials_rollback.sql` after reverting code. |
