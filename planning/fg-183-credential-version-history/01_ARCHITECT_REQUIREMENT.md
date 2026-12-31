# 01 — Requirement (fg-183)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

`ProviderRegistryService.create` and key rotation store a single ciphertext in
`provider_credentials.api_key_encrypted`; rotation discards the prior secret.
Operators cannot list past credential versions, see who rotated a key or which
models were attached, or restore a previous key after an invalid rotation.
fg-54 D12 tracks this gap.

## Goals

1. Store bounded, encrypted credential version history in the existing fleet
   credential owner (`provider_credentials`) with one active version.
2. Expose metadata-only history listing and an atomic rollback endpoint with
   owner/project isolation, idempotency and audit redaction.
3. Integrate history preview and confirmed rollback into the existing Model
   Registry credentials panel with loading, error and empty states.

## Non-goals

- A parallel credential system or history for legacy `project_credentials`,
  Git webhook secrets or other owners.
- Cloud/KMS/HSM, plugin systems or new external services.
- Restoring non-secret credential fields from a version (`00` D1).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `provider_credentials` is the fleet's single credential owner used by `ProviderRegistryService`, `ProviderService`, runtime provider-config and model discovery. | History/rollback would act on the wrong owner. | Code audit of `provider_credentials` consumers; fg-54 design. | validated |
| A2 | Existing local `utils/crypto` AES-256-GCM ciphertext can be copied between credential and version rows without plaintext exposure or re-encryption. | Rollback would need decrypt/re-encrypt and add a weaker path. | `crypto.js`; real-PG integration decrypts stored ciphertext. | validated |
| A3 | Existing PATCH rotation (`apiKey` present) is the secret-change path; metadata-only PATCHes keep `version` unchanged. | Rotating semantics could break clients/tests. | Existing `ProviderRegistryService.update` and provider registry tests. | validated |
| A4 | A constant/env retention window (default 10, max 50) is sufficient; per-credential retention UI is out of scope. | Unbounded table growth or missing policy UI. | `PROVIDER_CREDENTIAL_VERSION_RETENTION` helper tests. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Migration 109 adds `provider_credential_versions` (+ rollback), backfills existing credentials as one active version, and the service creates encrypted version rows on credential create and key rotation, pruning to the bounded retention window. | Migration registration/apply/rollback/backfill test; unit/integration tests show ciphertext only, v1 seeded, rotation increments from max version, deactivates old, prunes retention. |
| FR2 | `GET /api/v1/provider-credentials/:id/versions` returns newest-first metadata only (id, version number, time, actor, label, provider/model info, active, masked hint) and enforces owner/project scope. | Route/service/OpenAPI tests assert metadata fields, 404 for foreign owner/credential, and no encrypted/plaintext secret in responses. |
| FR3 | `POST /api/v1/provider-credentials/:id/versions/:versionId/rollback` atomically activates a prior version, restores its ciphertext to the current credential, preserves history, is idempotent, serializes concurrent updates and rejects missing/foreign versions. | Unit/integration/route tests cover rollback, idempotent repeat, concurrency, foreign credential/version 404, monotonic next rotation and history preservation. |
| FR4 | Version creation and rollback write audit events (`provider_registry_events`) with secret/redacted metadata; no secret material appears in audit, logs, errors or responses. | Unit redaction test and real-PG integration assert audit event types/metadata and absence of plaintext/ciphertext secrets. |
| FR5 | The Model Registry providers view loads version history, previews metadata, confirms rollback, shows loading/error/retry/empty states and supports an optional rotation label. | Vitest component and API-client tests cover list, states, confirm/cancel, rollback refresh, label payload and hidden controls without permission. |
| NFR1 | Existing credential APIs, encryption-at-rest, model resolution and runtime provider-config behavior remain backward compatible; metadata-only updates do not create versions and deleting a credential cascades history. | Existing `providerRegistry`/`providerService` suites stay green; integration asserts metadata update, provider resolution ciphertext and cascade delete. |

## In scope

- Migration 109, `ProviderRegistryService` version/rollback/audit logic, Joi
  label validation, routes and OpenAPI annotations/artifacts.
- Frontend provider registry API client, `Providers.vue` history UI and
  validator/contract tests.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New list/rollback version endpoints; PATCH accepts optional `label` with `apiKey`. | `backend/src/api/providerRegistry.js`, `frontend/src/api/providerRegistry.ts`, generated spec/service |
| Database/migrations | New `provider_credential_versions` table, partial unique active index and backfill; rollback drops it. | `backend/src/migrations/109_provider_credential_versions.sql` |
| Frontend | Credential card adds History panel, metadata preview, rollback confirmation and rotation label input. | `frontend/src/views/Providers.vue` |
| Agent/harness | None; runtime provider-config continues to read the current `provider_credentials.api_key_encrypted`. | `agent/` unaffected |
| Permissions/auth | Reuses JWT + registry scope checks (owner, project owner/admin, super_admin); foreign caller gets 404. | `ProviderRegistryService.assertScope` |
| Background jobs/external calls | None; no new services or network calls. | n/a |
| Downstream tickets | Implements fg-54 D12; D1–D3 remain in the fg-183 register. | `planning/DONE/fg-54-agent-fleet/00_ARCHITECT_CHECKLIST.md` |
| Rollback | Revert code/UI/docs; run migration 109 rollback to drop history table; current credentials remain intact. | git revert + `109_*_rollback.sql` |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Non-secret snapshot rollback, external key stores and non-fleet credential
  owners — see `00` D1–D3.

## Dependencies

- Depends on: fg-54 (provider registry and credential owner).
- Blocks: none.
