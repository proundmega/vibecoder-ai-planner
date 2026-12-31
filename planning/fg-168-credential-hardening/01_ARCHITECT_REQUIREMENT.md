# 01 — Requirement (fg-168)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), status/deferrals (`00`).

## Problem

`fg-53` D13: `GET /api/v1/credentials/:projectId/credentials/decrypt` is
JWT-authenticated but never checks project ownership/membership, so any
authenticated user can ask for another project's decrypted credential by id and
type; `GET /projects/:projectId/credentials` (list) has the same gap, and
delete/rotate look up credentials by id without restricting the project. Agents
cannot reach the route today, but the horizontal accession gap is unsafe before
any future exposure.

`fg-39` D15: legacy repo profiles and dry-run validation rows may still contain
literal credentials (URL userinfo, key/value secrets, short client flags,
tokens, private keys) because validation rejected them only after earlier rows
were stored. Read-time redaction protects members, but the raw values remain at
rest and surface to the owner or a database/backup reader. There is no storage
scrub migration.

## Goals

- Enforce project membership/ownership on project credential read/decrypt and
  mutation routes using the shared project access policy; keep super_admin
  bypass and existing permission codes; reject agents and outsiders without
  leaking secrets.
- Audit adjacent credential read/decrypt surfaces and fix only confirmed
  project-scoping gaps.
- Add a registered, idempotent, batched, transactional data migration that
  scrubs legacy literal credentials from repo profile and validation snapshots
  with the existing redaction utilities, preserving structure, hashes,
  versions, statuses and non-secret fields; log only bounded counts.
- Prove behavior with unit/route tests and at least one real-PostgreSQL
  integration test, preserve existing behavior and keep default settings
  unchanged.

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GET /api/v1/credentials/:projectId/credentials/decrypt` authorizes project ownership/membership before decrypting: owner and project members allowed, `super_admin` bypasses membership for existing projects, missing project returns 404 (including for `super_admin`), outsider returns 403 and decryption is never called; JWT-only route rejects agent credentials/tokens; existing permission behavior is unchanged and no secret appears in errors or logs. | `credentialRoutes.test.js` owner/member/outsider/missing/super_admin (including missing-project)/agent/error cases pass; `credentialController.test.js` passes. |
| FR2 | Adjacent credential accession audit: `GET /api/v1/credentials/:projectId/credentials` enforces the same membership; mutation routes keep `PROJECT_MANAGE_MEMBERS` and add membership; delete/rotate SQL require both credential id and project id so cross-project credential ids cannot be changed. Audit confirms `POST /providers/resolve`, `/provider-credentials*` and repo-profile mTLS reads/writes already enforce project/owner scope (no bypass found). | `credentialRoutes.test.js` rejects outsiders on list/delete/rotate and scopes calls; `credentialService.test.js` asserts `project_id` filters; existing `providersResolveScope.test.js`, `providerRegistry.test.js`, `repoProfilesApi.test.js` remain green. |
| FR3 | Data migration `100_credential_scrub.js` scrubs `repo_profiles.profile`, `repo_profile_validations.profile`, `.result` and `.error` using `redactProfile`/`redactResult`/`redactText`; literal passwords, URL userinfo, key/value tokens, bearer tokens, short client flags and private keys are removed while non-secret structure, service metadata, versions, statuses, timestamps, `profile_hash` and validation success remain intact; safe on empty/clean rows and idempotent on a second run. | `credentialScrubMigration.test.js` fixtures and `repoProfileCredentialScrub.integration.test.js` real-PG rows pass; second run scrubs zero rows and leaves rows byte-identical. |
| FR4 | Migration registration and safe operation: `100_credential_scrub.js` is in `DATA_MIGRATIONS`; ledger/baseline logic baselines legacy data migration(s) but still runs additive numbered data migrations on post-cut databases; work is batched in per-batch transactions with bounded counts-only logging; irreversibility/rollback (backup restore only; raw secrets intentionally destroyed) is documented. | `migrationLedger.test.js` registration/baseline cases and `migrationLedger.integration.test.js` pass; unit/integration scrub logs contain no fixture secrets. |
| NFR1 | Security: authorization runs before decrypt/service work, errors never echo decrypted keys or request secrets, migration logs contain only table/count/batch numbers, and agent tokens cannot access JWT-only credential routes. | Route error/agent assertions, migration log assertions and credential hygiene check pass. |
| NFR2 | Compatibility: no default weakening, no new role/permission, no response-shape change; OpenAPI only documents added 403/404 outcomes; existing backend/frontend/agent suites and contract tests stay green. | Full `bash scripts/verify-local.sh`, contract test and generated API artifact check pass. |
| NFR3 | Verification/planning: every requirement maps to named tests and matrix rows; planning checks, suite matrix and `git diff --check` pass; DONE suites are not rewritten. | `node planning/check-planning.js`, `node planning/check-templates.js`, `node planning/verify-matrix.js --suite fg-168`, `git diff --check` pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Legacy literal credentials live only in the profile and validation JSONB/text columns (events metadata holds field names/ids, not secrets). | A wider scrub would be needed; read-time redaction already covers events. | `RepoProfileService.recordEvent` metadata inspection; scrub integration test on real tables. |
| A2 | Keeping stored `profile_hash` unchanged preserves exact validation-to-profile linking, whereas recomputing could make previously distinct legacy snapshots collide after redaction. | Activation evidence could match an edited profile; tests would need hash migration. | `RepoProfileService.activate`/`ValidationService.request` hash comparisons; integration test asserts hash preserved. |
| A3 | `redactProfile`/`redactResult`/`redactText` are the canonical read-time scrubs and are idempotent enough that re-scrubbing produces no change. | Scrub would repeat updates or diverge from read-time output. | Unit fixture re-scrub assertions and second-run integration check. |
| A4 | Agent credentials are never accepted by `verifyToken` (JWT-only), and explicit `req.agent` rejection adds defense in depth. | An agent auth path could reach the route; route test would fail. | `credentialRoutes.test.js` X-API-Key and `at_` bearer rejection cases. |
| A5 | The data migration runs at maintenance time; batched keyset scans by UUID id are sufficient for existing rows and reruns finish after interruption. | Concurrent inserts could need a second run; ledger/idempotency makes rerun safe. | Batched unit/integration tests; migration header notes rerun safety. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | `GET /credentials/:projectId/credentials` and `/decrypt` now document/enforce 403/404 membership; mutation routes enforce membership plus existing permission; response shapes unchanged; OpenAPI spec regenerated. | `backend/src/api/credentials.js`, `backend/src/api/openapi-generated.json` |
| Database/migrations | Data-only migration `100_credential_scrub.js` registered in `DATA_MIGRATIONS`; no schema change; baseline logic distinguishes legacy vs additive data migrations. | `backend/src/migrations/apply.js`, `100_credential_scrub.js` |
| Frontend | None; no generated client type change (responses added only). | `scripts/check-generated-api.sh` |
| Agent/harness | None; agent repo-profile reads keep existing owner-scoped access and receive scrubbed stored profiles. | No agent code change |
| Permissions/auth | Reuses `ProjectAccessService` membership, super_admin bypass and `PROJECT_MANAGE_MEMBERS`; no new permission; agents still rejected on JWT routes. | `credentialController.js`, `ProjectAccessService.js` |
| Background jobs/external calls | Migration runs via existing `db:migrate` data-migration runner; no new job/provider call. | `apply.js` |
| Downstream tickets | Closes `fg-53` D13 and `fg-39` D15 (reconciliation notes after merge, not rewrites). | `planning/DONE/fg-53-agent-enrollment/`, `planning/DONE/fg-39-repo-environment-profiles/` |
| Rollback | Code revert restores prior behavior; scrub cannot restore raw secrets (restore backup if needed); data migration ledger can be re-run safely. | `100_credential_scrub.js` header; `03` migration notes |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Encrypting repo-profile secret values at rest — see `00` D1/D2.
- Bash HTTP integration expansion — see `00` D3.
- Rewriting DONE fg-39/fg-53 history — see `00` D1.

## Dependencies

- Depends on: merged `fg-39` (repo profiles, redaction utilities, validation
  tables), merged `fg-53` (agent auth and D13 report), `ProjectAccessService`
  (fg-45).
- Blocks: none.
