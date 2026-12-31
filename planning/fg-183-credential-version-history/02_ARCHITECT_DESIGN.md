# 02 — Design (fg-183)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | Yes | `backend/src/api/providerRegistry.js`, `backend/src/services/ProviderRegistryService.js` | Credential PATCH rotates `api_key_encrypted` and increments `version`; no history or rollback. |
| Database table/column | Yes | `backend/src/migrations/056_agent_fleet.sql` (`provider_credentials`), `058_provider_registry_events.sql` | Only one encrypted secret per credential; no version table. |
| Frontend API client | Yes | `frontend/src/api/providerRegistry.ts` | No version list/rollback calls or rotation label field. |
| Frontend view/component/route | Yes | `frontend/src/views/Providers.vue` | Edit form rotates a key; credential card has no history/rollback UI. |
| Agent code | No | `agent/` audited | Runtime provider-config already reads current `provider_credentials.api_key_encrypted`; no agent change needed. |
| Legacy credentials | Yes | `project_credentials`, Git webhook secrets | Separate owners; out of scope per fg-54 D12 (see `00` D3). |

**Key insight:** extend the existing fg-54 `provider_credentials` owner and its
`provider_registry_events` audit stream; keep the current encrypted column as
the active secret so all runtime/resolution consumers stay unchanged.

## Design summary

Migration 109 creates `provider_credential_versions` with encrypted secret
ciphertext, masked hint, provider/model metadata, optional label, actor,
timestamps and an `is_active` flag. A partial unique index guarantees at most
one active version per credential. Existing credentials are backfilled once as
an active version using their current ciphertext (masked as `****`).

`ProviderRegistryService.create` writes the credential and version 1 in one
transaction. Key rotation in `update` locks the credential row `FOR UPDATE`,
backfills a missing baseline version (for directly-inserted rows), deactivates
the old active row, computes `MAX(version_number)+1`, updates the current
ciphertext/version and inserts the new encrypted version with optional label
and model snapshot, then prunes older inactive rows to the bounded retention
(default 10, env `PROVIDER_CREDENTIAL_VERSION_RETENTION`, max 50). Non-secret
PATCHes keep the original single UPDATE path and do not create versions.

Rollback locks the credential and target version rows in a transaction, verifies
scope and that the version belongs to the credential, activates the target,
deactivates the previous active row and copies the target ciphertext into
`provider_credentials.api_key_encrypted` while setting `version` to the target
version number. Repeat rollback to the active version is a no-op (`changed:
false`). Next rotation uses `MAX+1`, so rollback never causes unique collisions.
The response strips encrypted fields and audit metadata passes through a
recursive key redactor. Provider caches are invalidated after create/update/
rollback so resolution and runtime config see the active secret.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Append a new version row on rollback copying the secret | Monotonic active row | Duplicate secrets and history rows; target does not become active. | Rejected; reactivate the prior row and set current version to it. |
| Reset credential.version to target and rotate with `version+1` | Simple | Unique collision after rolling back older than latest; lost monotonicity. | Rejected; next version is `MAX(version_number)+1`. |
| Store secret history in `provider_registry_events` | No new table | Audit is append-only/not designed for secret storage or bounded retention. | Rejected; dedicated version table with explicit retention. |
| Version every metadata-only PATCH | Full snapshot history | Noisy secret history; changes existing `version` semantics and tests. | Rejected; versions represent secret changes only. |

## Data model & migrations

```sql
CREATE TABLE provider_credential_versions (
  id BIGSERIAL PRIMARY KEY,
  credential_id BIGINT NOT NULL REFERENCES provider_credentials(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  api_key_encrypted TEXT NOT NULL,
  api_key_masked VARCHAR(32) NOT NULL DEFAULT '****',
  provider_type VARCHAR(50), base_url TEXT, label VARCHAR(120),
  model_info JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (credential_id, version_number)
);
CREATE UNIQUE INDEX uq_provider_credential_versions_active
  ON provider_credential_versions(credential_id) WHERE is_active = TRUE;
```

- Migration: `backend/src/migrations/109_provider_credential_versions.sql`
- Rollback: `backend/src/migrations/109_provider_credential_versions_rollback.sql`
- Backfill: yes — one active version per existing `provider_credentials` row,
  idempotent `WHERE NOT EXISTS` + `ON CONFLICT DO NOTHING`.
- Apply order: appended after upstream migrations (`099`/`101`/`102`/`107`/`104`) at the end of the array in `apply.js`.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/provider-credentials/:id/versions` | JWT + registry scope | none | `{ success: true, data: [metadata...] }` newest first, no secret fields | 401, 404 credential |
| POST | `/api/v1/provider-credentials/:id/versions/:versionId/rollback` | JWT + registry scope | none | `{ success: true, data: { credential, version, changed } }` | 401, 404 credential/version |
| PATCH | `/api/v1/provider-credentials/:id` | JWT + registry scope | existing fields + optional `label` only with `apiKey` | existing credential shape | 400 validation, 404, 409 name conflict |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Partial rotation leaves credential and history inconsistent | Failure mid-update/insert | Query rejects; transaction aborts | Single transaction with `BEGIN/COMMIT/ROLLBACK`; unit failure-injection test | Retry rotation; prior key remains intact |
| Concurrent rotations/rollback overwrite each other | Two admins rotate/roll back at once | Integration concurrent update test | Credential row locked `FOR UPDATE`; exactly one active version and matching key | Refresh history and retry if needed |
| Foreign/missing version rollback | Guessed id or version from another credential | 404 `VERSION_NOT_FOUND`/`CREDENTIAL_NOT_FOUND` | Query constrains `id` + `credential_id`; scope check before mutation | None; verify credential id |
| Retention prunes a needed old version | Many rotations exceed window | Old version absent from list | Default 10 / env bounded 50; active row never pruned; prune test | Create new rotation; D2 covers longer retention |
| Audit write failure | DB/audit error | Existing best-effort `audit()` catches | Transaction already committed; audit retried by operator investigation | Inspect logs/event table |
| Invalid stored ciphertext on rollback | Manual DB corruption | Decrypt fails later in provider path | Ciphertext copied without decryption; integration decrypts both versions | Rotate a fresh key |

## Security considerations

- Authentication/authorization: `verifyToken` + existing `assertScope` (owner,
  project owner/admin member, super_admin); foreign callers receive 404 to
  avoid existence oracle. Both list and rollback enforce scope in service.
- Input validation: Joi validates rotation `label` (trimmed 1–100 chars) and
  requires `label` only with `apiKey`; rollback versionId must be numeric.
- Secrets: only AES-256-GCM ciphertext and masked hint are stored; list never
  selects ciphertext; `publicCredential`/`publicVersion` strip encrypted/plain
  fields; no secret is logged. Integration asserts ciphertext != plaintext.
- Audit: create/rotate/version-created/rolled-back events carry version ids,
  labels and versions only; recursive redactor drops secret-like metadata keys.
- Concurrency/idempotency: row locks serialize writers; unique active index is
  defense-in-depth; repeat rollback is no-op without duplicate audit.
- Data exposure: masked tail hint only (existing `maskToken`), actor name/email
  from user join, model names/display names only; no PII beyond existing admin
  registry UI.

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Rollback atomicity/current key swap | Wrong ciphertext would break runtime auth | Integration asserts current/active decrypt equals target; transaction failure test |
| Scope isolation | Version endpoint could leak/modify foreign credentials | Unit/integration foreign user + foreign version tests |
| Secret leakage | Audit/response/frontend could expose secrets | Response strip tests, redaction test, real-PG audit/response assertions |
| Retention/concurrency | Prune active row or lost update | Retention/concurrency integration tests; `MAX+1` rotation |
| Backward compatibility | Existing rotation/PATCH consumers | Existing providerRegistry/providerService/route suites green |

## Rollout

1. Deploy backend + migration 109 and frontend UI together; existing credentials
   are backfilled and existing APIs remain compatible. No feature flag needed;
   history is additive on the existing credential owner.
2. Rollback: revert the change and run
   `109_provider_credential_versions_rollback.sql` if the history table must be
   removed; `provider_credentials` and runtime resolution are unaffected.
