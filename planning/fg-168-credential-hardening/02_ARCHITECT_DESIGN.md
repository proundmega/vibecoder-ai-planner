# 02 — Design (fg-168)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), status (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | yes | `backend/src/api/credentials.js`, `backend/src/controllers/credentialController.js`, `backend/src/services/CredentialService.js` | decrypt/list use `verifyToken` and project existence only; no membership check. Delete/rotate filter by credential id only. `ProjectAccessService` already provides membership + super_admin bypass. |
| Credential-adjacent routes | yes | `backend/src/api/providers.js`, `backend/src/api/providerRegistry.js`, `backend/src/services/ProviderRegistryService.js`, `backend/src/api/repoProfiles.js`, `backend/src/services/RepoProfileService.js` | Already scoped: provider resolve checks owner/admin-member membership; provider credentials use `assertScope`/`canManageProject`; repo-profile read/write/mTLS use `assertCanRead`/`assertCanWrite` and agent owner check. No confirmed bypass beyond `/credentials`. |
| Database tables/columns | yes | `backend/src/migrations/050_repo_profiles.sql`, `065_repo_profile_single_draft.sql`, `067_repo_profile_events.sql` | `repo_profiles.profile` JSONB and `repo_profile_validations.profile`/`result` JSONB + `error` TEXT may hold legacy literals; `profile_hash` links a profile to exact validation evidence. |
| Redaction utilities | yes | `backend/src/utils/repoProfileRedaction.js` | Owner-aware read-time `redactProfile`/`redactResult`/`redactText` exist; no storage rewrite. |
| Migration runner/ledger | yes | `backend/src/migrations/apply.js` | SQL files plus `DATA_MIGRATIONS` with `schema_migrations` ledger; clean-cut baseline currently marks all data migrations applied. |
| Frontend API client | yes | `frontend/src/api/generated/services/CredentialsService.ts` | Response shapes unchanged; no client change needed. |
| Frontend view/component/route | yes | project credential UI uses the existing routes | No UI behavior change; 403/404 now authoritative from controller. |
| Agent code | yes | `agent/src/main/java/.../RepoProfile` consumers | Agent repo-profile reads already owner-scoped; stored rows returned to agents become scrubbed automatically. |

**Key insight:** extend existing backend authorization and add a data-only
migration; no new table, permission, route or frontend surface.

## Design summary

Credentials: every controller handler calls a small `assertProjectAccess`
wrapper that rejects `req.agent`, checks project existence with
`Project.findById` (404 for missing/deleted projects before any bypass), then
delegates to `ProjectAccessService.assertProjectMember(actorUserId, projectId,
{ role })`. That preserves the shared policy (owner or `project_memberships`
row, explicit `super_admin` bypass for existing projects, 403 for outsiders)
and keeps missing-project handling independent of the super_admin bypass. Existing
route-level `requireAnyPermission('PROJECT_MANAGE_MEMBERS')` on writes remains,
so managers need permission **and** membership; read/decrypt require
membership only, matching existing repo-profile read policy. Delete/rotate pass
`projectId` into the service and SQL filters on `id` + `project_id`, closing
cross-project id reuse. No secret is interpolated into errors or logs.

Scrubbing: a registered JS data migration imports the same redaction
utilities as read-time formatting. It scans each target table in UUID-keyed
batches (`FOR UPDATE`, one transaction per batch), computes column updates,
and updates only changed columns with deep-equality checks. `profile_hash`,
versions, statuses, timestamps and non-secret fields are not touched. Logs
emit only table name, scanned count and scrubbed count; the CLI prints one
summary line. Reruns are no-ops.

Why keep `profile_hash`: activation compares the stored profile hash with
successful validation snapshots. Recomputing hashes after redaction could make
two previously different historical snapshots equal and let stale validation
activate an edited profile; preserving the hash keeps the original exact-match
semantics. The hash is not a secret and is already non-reversible.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · Controller wrapper using `ProjectAccessService` + data-only JS scrub | Reuses shared membership policy and redaction patterns; no schema change; testable/idempotent | Migration runs JS in the existing data-migration step; no DB-only SQL regex parity | chosen |
| B · Duplicate membership SQL in each credential query | One query fewer | Diverges from shared policy and super_admin/membership rules across routes | rejected |
| C · Recompute `profile_hash` after scrubbing | Hash reflects scrubbed content | Can collide distinct legacy snapshots and break validation semantics; requires cross-table rewrite | rejected |
| D · SQL-only regex scrub | Runs in SQL migration with rollback file | Cannot reuse canonical redaction patterns/private-key/token rules; risk of divergence | rejected |

## Data model & migrations

- Data migration: `backend/src/migrations/100_credential_scrub.js`, registered
  in `DATA_MIGRATIONS` in `backend/src/migrations/apply.js` after
  `migrate_provider_api_keys.js`.
- No schema change. Targets:
  - `repo_profiles.profile` -> `redactProfile(row.profile)`
  - `repo_profile_validations.profile` -> `redactProfile(row.profile)`
  - `repo_profile_validations.result` -> `redactResult(row.result)`
  - `repo_profile_validations.error` -> `redactText(row.error)`
- Batched by `ORDER BY id LIMIT 100` with keyset cursor; per-batch transaction
  `BEGIN` -> `SELECT ... FOR UPDATE` -> changed-row `UPDATE`s -> `COMMIT`; any
  error rolls back the batch and aborts, leaving earlier batches scrubbed and
  ledger unmarked so rerun resumes safely.
- Baseline/ledger: `isBaselineDataMigration` baselines legacy unnumbered/≤59
  data migrations on post-cut databases but treats numbered `100_...` as
  additive so it runs on already clean-cut databases.
- Rollback: raw secrets are intentionally destroyed, so no SQL/data rollback
  recreates them. Reverting the application code is safe; restore a
  pre-migration backup only if the original literal values are required.

## API contract

No response-body shape change. Membership outcomes are now documented on the
two read/decrypt routes:

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/credentials/{projectId}/credentials` | JWT project member / super_admin | path id | `{ success, data: [...] }` | 401, 403 outsider, 404 missing project |
| GET | `/api/v1/credentials/{projectId}/credentials/decrypt` | JWT project member / super_admin | query `type` | `{ success, data: { credentialType, key } }` | 400 missing type, 401 agent/missing token, 403 outsider, 404 project/credential |
| POST/PATCH/DELETE/rotate | `/api/v1/credentials/{projectId}/credentials...` | JWT + `PROJECT_MANAGE_MEMBERS` + project member / super_admin | existing body | existing shape | existing + 403 outsider |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Cross-project decrypt/list | Outsider with valid JWT calls another project id | 403 with no decrypted key; `CredentialService.getDecryptedKey` not called | `credentialRoutes.test.js` outsider/missing tests; `02` security wrapper | None; verify logs for repeated 403 |
| Cross-project credential mutation by id | Member of project A supplies project B credential id | 403 outsider and SQL scopes `id` + `project_id` | Route outsider test + `credentialService.test.js` SQL assertions | None |
| Missing project leaks existence | Deleted/unknown project id | `assertProjectAccess` checks `Project.findById` before membership/super_admin bypass and throws NotFoundError | `credentialRoutes.test.js` 404 cases including super_admin decrypt/list/add | None |
| Decrypt error leaks secret | Crypto failure or injected error | Error response only generic message/stack, no key field; test asserts secret absent | `credentialRoutes.test.js` decrypt-failure test | Check logs; rotate credential if suspected compromise |
| Scrub fails mid-run | DB error in a batch | Batch `ROLLBACK`, non-zero exit, ledger not recorded | Unit rollback test; per-batch transactions; rerun idempotent | Fix DB issue, rerun `npm run db:migrate` |
| Scrub second run repeats or corrupts rows | Manual rerun or ledger replay | `scrubbed=0`, compact/no-op logs, rows unchanged | Unit idempotency + real-PG second-run equality test | None |
| Baseline skips new scrub on post-cut DB | Clean-cut DB without ledger | `isBaselineDataMigration` returns false for `100_...`; ledger integration test | `migrationLedger.test.js` and integration re-run | None |
| Logs expose secret values | Migration/route errors or progress | Logs contain only counts/table names; fixture assertions | Unit/integration log assertions + credential hygiene script | Redact log pipeline if external logs are shipped |

## Security considerations

- Authentication: JWT via `verifyToken`; agent `X-API-Key`/`at_` bearer is
  rejected (401) and controller explicitly refuses `req.agent`.
- Authorization: controller `Project.findById` existence check first, then
  `ProjectAccessService.assertProjectMember` — owner or `project_memberships`
  row, only `super_admin` bypass; mutation routes retain
  `requireAnyPermission('PROJECT_MANAGE_MEMBERS')`.
- Input validation: existing Joi body schemas and required `type` query remain;
  no new parser.
- Secrets: decrypted keys only returned after membership check; no key logging;
  scrub uses existing redaction for URL userinfo, key/value pairs, client
  flags, bearer tokens, long token formats, private keys and generated-password
  hex; logs only counts; `profile_hash` preserved.
- Audit: migration summary counts logged; repo-profile lifecycle events remain
  unchanged (event metadata never held secret values).
- Rate limiting / abuse: unchanged; existing auth rate limits/ApiToken scope
  middleware apply before controller.
- Data exposure: raw literal credentials no longer remain in profile/validation
  rows after migration; read-time redaction remains defense in depth for any
  row inserted by legacy paths or restored backups.

## Performance

- Expected load: one maintenance-time scan of `repo_profiles` and
  `repo_profile_validations`; batch size 100 bounds memory and lock duration.
- Query/index risks: keyset `id` scan uses primary key index; `FOR UPDATE`
  locks only the current batch; per-row updates only for changed rows.
- Pagination: not an API change; validation list pagination unchanged.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| `redactResult` redacts non-secret keys containing broad secret words | Could over-redact a result key; existing read-time output already does this | Use canonical utility as requested; tests assert normal command/exit/duration fields remain |
| Malformed/non-object JSONB values | Scrub might throw | Helpers return null for null/non-objects; `redactProfile`/`redactResult` preserve primitives; integration/unit null cases |
| UUID keyset misses concurrent inserts with lower id | New rows inserted during maintenance might not scrub | Data migration should run in maintenance window; rerun is safe/idempotent; ledger notes |
| Null/legacy `profile_hash` | Activation already has fallback | Scrub leaves null hash untouched; existing validation/activation tests remain green |
| Actor has global admin role but no membership | Could still expect access | Matches existing project route policy: project admins must be members; super_admin bypass only; tests cover outsider admin |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Credential route authorization | Horizontal privilege escalation and secret exposure | `credentialRoutes.test.js`, `credentialController.js` wrapper, compare `ProjectAccessService.js` |
| Credential SQL scoping | Cross-project id reuse on delete/rotate | `credentialService.test.js` SQL parameter assertions |
| Scrub semantics | Data loss of non-secret fields or broken activation evidence | `credentialScrubMigration.test.js` fixtures + real-PG integration equality/hash assertions |
| Migration ledger baseline | New data migration skipped on clean-cut DB | `migrationLedger.test.js`, `migrationLedger.integration.test.js`, `apply.js` diff |
| Log hygiene | Secrets echoed from migration or route errors | log fixture assertions, `scripts/check-credential-hygiene.sh` |

## Rollout

1. Apply data migration through the normal `db:migrate` path (or `migrate`
   runner in deployment) — scans empty/clean DBs safely and records ledger.
2. Deploy backend authorization changes; clients see 403 for non-members on
   credential routes and 404 for missing projects.
3. Verify migration summary counts in logs and spot-check read-time redaction
   for owners/members; no frontend flag or agent rollout needed.
4. Rollback: revert code if needed; scrub is intentionally irreversible
   without a pre-migration backup.
