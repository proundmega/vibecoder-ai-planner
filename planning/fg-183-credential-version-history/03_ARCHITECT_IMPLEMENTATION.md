# 03 — Implementation (fg-183)

## Plan

1. Migration 109 + registration + rollback, version/rollback service, routes,
   validator and OpenAPI annotations — verify targeted Jest tests.
2. Frontend API client, Model Registry history panel, validator/contract — verify
   targeted Vitest and typecheck.
3. Real-PG migration apply/rollback/backfill and lifecycle/concurrency/
   retention/isolation tests on disposable PostgreSQL.
4. Planning index reconciliation and local verification (`verify-local.sh`).

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/109_provider_credential_versions.sql` | CREATE | Bounded encrypted version table, active partial unique index, backfill. |
| `backend/src/migrations/109_provider_credential_versions_rollback.sql` | CREATE | Drops the version table without touching current credentials. |
| `backend/src/migrations/apply.js` | MODIFY | Registers 109 at the end of the array after upstream 099/101/102/107/104 migrations. |
| `backend/src/services/ProviderRegistryService.js` | MODIFY | Transactional create/rotation versioning, retention, metadata list, atomic/idempotent rollback, scoped/redacted audit. |
| `backend/src/validators/providerRegistry.js` | MODIFY | Optional rotation `label` (requires `apiKey`). |
| `backend/src/api/providerRegistry.js` | MODIFY | `GET .../versions` and `POST .../versions/:versionId/rollback` with OpenAPI docs. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated spec with version routes. |
| `backend/src/__tests__/providerCredentialVersions.test.js` | CREATE | FR1–FR4/NFR1 unit tests. |
| `backend/src/__tests__/providerRegistryRoutes.test.js` | MODIFY | FR2/FR3 route, label validation and 404 tests. |
| `backend/src/__tests__/providerRegistry.test.js` | MODIFY | Crypto mock `maskToken` for existing create tests. |
| `backend/src/__tests__/openapiProviderVersionsContract.test.js` | CREATE | FR2/FR3 OpenAPI no-secret schema contract. |
| `backend/src/__tests__/integration/providerCredentialVersions.integration.test.js` | CREATE | FR1–FR4/NFR1 real-PG migration, encryption, rollback, isolation, concurrency, retention. |
| `frontend/src/api/providerRegistry.ts` | MODIFY | Version types, list/rollback client calls, rotation `label`. |
| `frontend/src/views/Providers.vue` | MODIFY | History button/panel, metadata preview, confirmed rollback, rotation label, states. |
| `frontend/src/api/generated/**` | MODIFY | Regenerated `ProviderCredentialsService` and index. |
| `frontend/src/api/validator.ts` | MODIFY | Secret-free version metadata list validator. |
| `frontend/src/__tests__/providerRegistry.test.ts`, `providerRegistryApi.test.ts`, `api-contract.test.ts` | MODIFY | FR5 UI/API and validator contract tests. |
| `planning/fg-183-credential-version-history/` | CREATE | Planning suite 00–03. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md`, `planning/DONE/fg-54-agent-fleet/00_ARCHITECT_CHECKLIST.md` | MODIFY | Index/status and fg-54 D12 reconciliation. |

## Migration notes

- File: `109_provider_credential_versions.sql` + `109_provider_credential_versions_rollback.sql`.
- Apply order: appended at the end of the array after upstream `099`/`101`/`102`/`107`/`104` migrations in `apply.js`.
- Backfill: existing `provider_credentials` rows get one active version from
  their current ciphertext; rollback drops only the history table.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | backend unit | `backend/src/__tests__/providerCredentialVersions.test.js` | Migration registration, encrypted create/rotation, retention pruning and bounds | `cd backend && npx jest --runInBand src/__tests__/providerCredentialVersions.test.js` |
| FR2 | backend unit | `backend/src/__tests__/providerCredentialVersions.test.js`, `backend/src/__tests__/providerRegistryRoutes.test.js`, `backend/src/__tests__/openapiProviderVersionsContract.test.js` | Metadata-only list, scope 404, route and no-secret OpenAPI schema | `cd backend && npx jest --runInBand src/__tests__/providerCredentialVersions.test.js src/__tests__/providerRegistryRoutes.test.js src/__tests__/openapiProviderVersionsContract.test.js` |
| FR3 | backend unit | `backend/src/__tests__/providerCredentialVersions.test.js`, `backend/src/__tests__/providerRegistryRoutes.test.js` | Atomic rollback, idempotency, transaction failure rollback, missing/foreign version 404 | `cd backend && npx jest --runInBand src/__tests__/providerCredentialVersions.test.js src/__tests__/providerRegistryRoutes.test.js` |
| FR4 | backend unit | `backend/src/__tests__/providerCredentialVersions.test.js`, `backend/src/__tests__/crypto.test.js` | Redacted audit metadata and crypto mask/encryption regression | `cd backend && npx jest --runInBand src/__tests__/providerCredentialVersions.test.js src/__tests__/crypto.test.js` |
| FR5 | frontend unit | `frontend/src/__tests__/providerRegistry.test.ts`, `frontend/src/__tests__/providerRegistryApi.test.ts`, `frontend/src/__tests__/api-contract.test.ts` | History list/metadata, loading/error/empty/retry, confirm/cancel rollback, label payload, validator contract | `cd frontend && npx vitest run src/__tests__/providerRegistry.test.ts src/__tests__/providerRegistryApi.test.ts src/__tests__/api-contract.test.ts` |
| NFR1 | backend unit | `backend/src/__tests__/providerCredentialVersions.test.js`, `backend/src/__tests__/providerRegistry.test.js`, `backend/src/__tests__/providerService.test.js` | Backward-compatible non-rotating update, list/create/rotate and provider resolution | `cd backend && npx jest --runInBand src/__tests__/providerCredentialVersions.test.js src/__tests__/providerRegistry.test.js src/__tests__/providerService.test.js` |

Real-PG integration coverage for FR1–FR4/NFR1 lives in
`backend/src/__tests__/integration/providerCredentialVersions.integration.test.js`
(`npm run test:integration`); migration 109 was also applied and rolled back on
a disposable `pgvector/pgvector:pg17` container.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-review | None blocking | Targeted unit/real-PG/UI tests, generated artifact check and planning checks green | Pending PR/human review |
| 1 | Independent review (PR #666) | Blocking: rotation/rollback transactions called `assertScope` through the global pool while holding a transaction client, risking pool re-entrancy/self-deadlock for project-scoped credentials. Non-blocking: integration cleanup left orphaned `provider_registry_events` rows after `ON DELETE SET NULL`; FR5 component test did not assert the History control is hidden without permission. | Passed the transaction client into `canManageProject`/`assertScope` for rotation and rollback; added a constrained-pool (max 1) regression test that fails pre-fix; scoped integration cleanup by project and actor; added the FR5 History-hidden assertion (`975e75f2`). | Pending re-review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `c44d0f2f` | Backend 295 suites / 3941 tests; frontend 94 files / 916 tests; targeted real-PG `providerCredentialVersions.integration.test.js` 2/2; typecheck + lint clean; migration 109 apply/rollback/re-apply verified on disposable PG | Passed; PR #666 in review (unmerged) |
| 2026-12-30 | `5efb9e6a` | `bash scripts/verify-local.sh` passed (backend 295 suites / 3941 tests + coverage, frontend 94 files / 916 tests + coverage/build, contract 47, generated API artifacts, credential hygiene, planning checks, agent 1773 tests with 10 skipped); full real-PG integration 50 suites / 372 tests passed (1 skipped); `node planning/verify-matrix.js --suite fg-183` 6/6 passed | Passed; PR #666 in review (unmerged) |
| 2026-12-30 | `975e75f2` | Targeted backend `providerCredentialVersions.test.js` 13/13 (constrained-pool regression confirmed failing before fix); full backend 295 suites / 3942 tests; frontend 94 files / 916 tests; real-PG integration 50 suites / 372 tests passed (1 skipped, fg-183 2/2, no residual fg-183 rows); `verify-matrix.js --suite fg-183` 6/6; planning checks, lint, typecheck and `git diff --check` clean | Passed; Round 1 blocking finding resolved; PR #666 in review (unmerged) |
| 2026-12-31 | `975e75f2` (rebased) | Rebased onto `master` after #661/#662/#663/#664/#665; resolved `apply.js` (109 registered after upstream 099/101/102/107/104), `frontend/src/api/validator.ts`, and `api-contract.test.ts` conflicts while keeping flow/quality contracts and provider version metadata validation; generated API artifacts check passed; `bash scripts/verify-local.sh --quick` passed (backend 324 suites / 4230 tests, frontend 107 files / 1004 tests, contract 51, planning checks, credential hygiene, agent gate tests 30); real-PG `providerCredentialVersions.integration.test.js` 2/2 on disposable pg17 after full migration apply; `git diff --check` clean | PR #666 rebased, unmerged |
