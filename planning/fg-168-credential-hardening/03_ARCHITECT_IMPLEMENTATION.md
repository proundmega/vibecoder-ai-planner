# 03 — Implementation (fg-168)

> **Owns:** work order, per-file changes, verification matrix, results.
> **Not here:** design rationale (`02`), signatures (`04`), status (`00`).

## Plan

1. **Credential authorization slice (fg-53 D13 / FR1–FR2)** — wrap every
   credential controller handler with `ProjectAccessService.assertProjectMember`,
   reject agent actors, scope delete/rotate SQL by project id, document 403/404
   outcomes and add route/service regression tests — verify:
   `cd backend && npm test -- --runInBand src/__tests__/credentialRoutes.test.js src/__tests__/credentialController.test.js src/__tests__/credentialService.test.js`.
2. **Legacy credential scrub (fg-39 D15 / FR3–FR4)** — add
   `100_credential_scrub.js` with pure row helpers and batched transactional
   runner using existing redaction utils, register in `apply.js` with baseline
   distinction, add unit fixtures, rollback/error tests and real-PG integration
   test — verify targeted unit + integration suites.
3. **Contract/docs/verification** — regenerate OpenAPI spec, create full
   planning suite and index rows, run full local verification, suite matrix,
   planning checks and `git diff --check`; record results.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/controllers/credentialController.js` | MODIFY | Add `assertProjectAccess` (rejects agent, checks project existence with `Project.findById` before membership/super_admin bypass, then uses `ProjectAccessService.assertProjectMember`); pass project scope to delete/rotate. |
| `backend/src/services/CredentialService.js` | MODIFY | Scope `deleteCredential` and `rotateCredential` SQL by `project_id` in addition to credential id. |
| `backend/src/api/credentials.js` | MODIFY | Document 403/404 membership/not-found outcomes for list and decrypt routes; keep 403 wording member-only (agent tokens are 401). |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated from JSDoc (`npm run generate:spec`); response metadata only. |
| `frontend/src/api/generated/services/CredentialsService.ts` | MODIFY | Regenerated client error-comment text from the OpenAPI spec (`npm run generate:api`). |
| `backend/src/migrations/100_credential_scrub.js` | CREATE | Data-only scrub of profile and validation rows with pure helpers, batched transactions, counts-only logging and idempotent rerun. |
| `backend/src/migrations/apply.js` | MODIFY | Register `100_credential_scrub.js` in `DATA_MIGRATIONS`; add `isBaselineDataMigration` so legacy data migrations baseline but additive numbered data migrations still run. |
| `backend/src/__tests__/credentialRoutes.test.js` | CREATE | Owner/member/outsider/missing/super_admin (including missing-project 404 for decrypt/list/add)/agent/error route matrix with real `ProjectAccessService` and mocked pool/service. |
| `backend/src/__tests__/credentialController.test.js` | MODIFY | Mock `ProjectAccessService` and `Project.findById` for controller unit tests. |
| `backend/src/__tests__/credentialService.test.js` | MODIFY | Assert project-scoped delete/rotate SQL params. |
| `backend/src/__tests__/credentialScrubMigration.test.js` | CREATE | Secret fixture scrub, structure/redaction/non-secret preservation, idempotency, empty/clean DB, rollback, invalid batch size, counts-only logs. |
| `backend/src/__tests__/integration/repoProfileCredentialScrub.integration.test.js` | CREATE | Real-PG batched scrub, hash/status/timestamp preservation, secret absence, idempotent second run and clean-row check. |
| `backend/src/__tests__/migrationLedger.test.js` | MODIFY | Assert data migration registration and baseline predicate. |
| `planning/fg-168-credential-hardening/00..03` | CREATE | Full high-risk planning suite and verification matrix. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-168 index row matching `00` status. |

## Migration notes

- Data migration: `backend/src/migrations/100_credential_scrub.js` (no SQL
  schema file; data-only).
- Apply order: appended to `DATA_MIGRATIONS` after
  `migrate_provider_api_keys.js`; ledger records the filename in
  `schema_migrations`.
- Baseline: legacy data migrations are baselined on a ledger-less post-cut
  database; numbered `100_credential_scrub.js` is additive and still runs.
- Backfill risk: per-batch transaction locks only the current batch; rerun is
  idempotent after interruption. Raw secrets are destroyed, so rollback is
  code-only (restore a pre-migration backup to recover literal values).

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | backend route/unit | `backend/src/__tests__/credentialRoutes.test.js`, `backend/src/__tests__/credentialController.test.js` | owner/member decrypt, outsider 403 before decrypt, missing 404, super_admin bypass only for existing projects (missing -> 404), agent/token 401, decrypt failure no secret | `cd backend && npm test -- --runInBand src/__tests__/credentialRoutes.test.js src/__tests__/credentialController.test.js` |
| FR2 | backend route/service/regression | `backend/src/__tests__/credentialRoutes.test.js`, `backend/src/__tests__/credentialService.test.js`, `backend/src/__tests__/providersResolveScope.test.js`, `backend/src/__tests__/repoProfilesApi.test.js` | list/delete/rotate outsider 403, permission + membership, project-scoped delete/rotate params, adjacent route scope regressions | `cd backend && npm test -- --runInBand src/__tests__/credentialRoutes.test.js src/__tests__/credentialService.test.js src/__tests__/providersResolveScope.test.js src/__tests__/repoProfilesApi.test.js` |
| FR3 | backend unit | `backend/src/__tests__/credentialScrubMigration.test.js` | fixture secrets/passwords/tokens/private keys redacted, non-secret structure/hash/status preserved, empty/clean/idempotent scrub, rollback and no logs secrets | `cd backend && npm test -- --runInBand src/__tests__/credentialScrubMigration.test.js` |
| FR4 | backend unit | `backend/src/__tests__/migrationLedger.test.js` | data migration registered above cut, baseline distinguishes legacy vs additive data migration | `cd backend && npm test -- --runInBand src/__tests__/migrationLedger.test.js` |
| NFR1 | backend security/unit | `backend/src/__tests__/credentialRoutes.test.js`, `backend/src/__tests__/credentialScrubMigration.test.js` | agent token rejection, no secret in route errors/logs, counts-only migration logs | `cd backend && npm test -- --runInBand src/__tests__/credentialRoutes.test.js src/__tests__/credentialScrubMigration.test.js` |
| NFR2 | full local verification | `frontend/src/__tests__/api-contract.test.ts`, `scripts/check-generated-api.sh`, `backend/src/__tests__/credentialRoutes.test.js` | existing suites green, contract/build/generated artifacts unchanged beyond spec metadata, credential hygiene passes | `bash scripts/verify-local.sh` |
| NFR3 | planning/matrix | `planning/fg-168-credential-hardening/03_ARCHITECT_IMPLEMENTATION.md` | matrix coverage, planning checks, template checks | `node planning/check-planning.js`; `node planning/check-templates.js` |

Additional verification outside the allowlisted matrix runner (recorded in Results):
real-PostgreSQL integration suites
`cd backend && npm run test:integration -- --runInBand repoProfileCredentialScrub migrationLedger`
and whitespace check `git diff --check`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None. | — | — |
| 1 | independent reviewer (PR #661) | Blocking: `assertProjectAccess` delegated to `ProjectAccessService.assertProjectMember`, whose `super_admin` early return skipped project existence, so missing-project list returned 200 `[]` and add hit an FK 500 instead of documented 404. Non-blocking: matrix listed real-PG integration files whose commands only ran unit tests; decrypt 403 wording claimed agent credentials (agent tokens are 401). | Added `Project.findById` existence check before membership/super_admin bypass; added super_admin missing-project route tests for decrypt/list/add and updated controller Project mock; corrected 403 wording and regenerated OpenAPI; aligned matrix claims/commands and documented separate real-PG verification; fixed in `160811d8`. | Pending re-review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `884c1c87` | Backend 295 suites / 3939 tests + coverage; frontend 94 files / 908 tests + coverage/typecheck/build; contract 45; agent 1773 tests (10 skipped); real-PG targeted integration 2 files / 3 tests; suite matrix 7/7; planning checks clean; `verify-local.sh` passed | Pass. PR #661 open for review. |
| 2026-12-30 | `160811d8` | Targeted credential suites 3 files / 31 tests; backend full 295 suites / 3940 tests; backend lint 0 errors; real-PG integration 2 files / 3 tests on a disposable PostgreSQL database; `scripts/check-generated-api.sh` up to date; `bash scripts/verify-local.sh` passed; suite matrix 7/7; `check-planning`/`check-templates`/`check-claims` passed; `git diff --check` clean | Round 1 review fixes verified. |
