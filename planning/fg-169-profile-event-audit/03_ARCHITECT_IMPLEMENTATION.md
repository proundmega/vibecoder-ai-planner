# 03 — Implementation (fg-169)

## Plan

1. Add migration 101 and rollback for append-only constraints/trigger, FK drop,
   retention index and apply registration — verify: migration unit + real-PG
   disposable-schema test.
2. Add `RepoProfileEventService` for bounded/redacted transactional event
   recording, bounded retention purge and startup/interval loop — verify:
   service unit tests.
3. Move create/update/activate/reactivate/retire event writes into the profile
   transaction, wire retention in `index.js`, validate/document env config —
   verify: service unit tests + real-PG lifecycle/fail-closed/retention tests.
4. Create planning suite, index rows, run full local verification, real-PG
   integration suite and matrix; open PR.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/101_repo_profile_event_audit.sql` | CREATE | Drop event FKs, add bounded constraints/index, append-only trigger with `repo_profile.allow_event_purge` guard. |
| `backend/src/migrations/101_repo_profile_event_audit_rollback.sql` | CREATE | Remove trigger/function/index/constraints and restore 067 FKs as `NOT VALID`. |
| `backend/src/migrations/apply.js` | MODIFY | Register migration 101 after 098. |
| `backend/src/services/RepoProfileEventService.js` | CREATE | Validate/bound/redact event metadata, transactional `record()`, bounded `purgeExpired()` with rollback/logging and `start()` retention loop. |
| `backend/src/services/RepoProfileService.js` | MODIFY | Write all lifecycle events inside mutation transactions with the same client; update becomes transactional; fail closed on event errors. |
| `backend/src/index.js` | MODIFY | Start repo profile event retention at startup/interval outside test mode and stop it on shutdown. |
| `backend/src/utils/envValidation.js`, `.env.example`, `docker-compose.yml` | MODIFY | Validate, document and forward `REPO_PROFILE_EVENT_RETENTION_*` bounds/defaults. |
| `backend/src/__tests__/repoProfileService.test.js` | MODIFY | Transactional event assertions, update transaction mocks, fail-closed rollback tests, FR4 read tests. |
| `backend/src/__tests__/repoProfileEventService.test.js` | CREATE | FR1/FR3/NFR1/NFR3 record metadata/redaction, retention bounds/caps/partial failure, env config and start-loop tests. |
| `backend/src/__tests__/repoProfileEventAuditMigration.test.js` | CREATE | Static migration/rollback registration and SQL guard checks. |
| `backend/src/__tests__/integration/repoProfileEventAuditMigration.test.js` | CREATE | Real-PG migration apply/rollback, trigger/constraints, parent-delete survival and purge GUC test. |
| `backend/src/__tests__/integration/repoProfileEventAudit.test.js` | CREATE | Real-PG transactional lifecycle commits, fail-closed event failure rollback, metadata redaction, direct update/delete rejection and bounded retention test. |
| `backend/src/__tests__/integration/repoProfiles.test.js` | MODIFY | Use retention purge GUC helper for event cleanup and keep existing lifecycle event read coverage. |
| `planning/fg-169-profile-event-audit/` | CREATE | Full planning suite (`00`–`03`). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-169 status. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + integration | `backend/src/__tests__/repoProfileService.test.js`, `backend/src/__tests__/repoProfileEventService.test.js`, `backend/src/__tests__/integration/repoProfileEventAudit.test.js` | Lifecycle events share the mutation transaction; commit ordering; create/update/activate fail closed and roll back with no orphan event | `cd backend && npx jest --runInBand src/__tests__/repoProfileService.test.js src/__tests__/repoProfileEventService.test.js` |
| FR2 | Backend unit + integration | `backend/src/__tests__/repoProfileEventAuditMigration.test.js`, `backend/src/__tests__/integration/repoProfileEventAuditMigration.test.js`, `backend/src/__tests__/integration/repoProfileEventAudit.test.js` | Append-only trigger rejects UPDATE/delete except purge GUC; FK drop survives parent delete; DB constraints reject bad metadata/version/status | `cd backend && npx jest --runInBand src/__tests__/repoProfileEventAuditMigration.test.js src/__tests__/repoProfileEventService.test.js` |
| FR3 | Backend unit + integration | `backend/src/__tests__/repoProfileEventService.test.js`, `backend/src/__tests__/integration/repoProfileEventAudit.test.js` | Cutoff-only bounded batches, max-batch cap, disabled days 0, partial failure rollback/log, startup+interval loop, real-PG old-only purge | `cd backend && npx jest --runInBand src/__tests__/repoProfileEventService.test.js src/__tests__/repoProfileEventAuditMigration.test.js` |
| FR4 | Backend unit + integration | `backend/src/__tests__/repoProfileService.test.js`, `backend/src/__tests__/repoProfilesApi.test.js`, `backend/src/__tests__/integration/repoProfiles.test.js` | Event reads keep owner/super-admin access, pagination bounds, newest-first ordering and unchanged response shape | `cd backend && npx jest --runInBand src/__tests__/repoProfileService.test.js src/__tests__/repoProfilesApi.test.js` |
| FR5 | Backend unit + integration | `backend/src/__tests__/repoProfileService.test.js`, `backend/src/__tests__/integration/repoProfileEventAudit.test.js` | All lifecycle event types fail closed with no best-effort fallback; no orphan event on rollback | `cd backend && npx jest --runInBand src/__tests__/repoProfileService.test.js src/__tests__/repoProfileEventService.test.js` |
| NFR1 | Backend unit + integration | `backend/src/__tests__/repoProfileEventService.test.js`, `backend/src/__tests__/integration/repoProfileEventAudit.test.js`, `backend/src/__tests__/integration/repoProfileEventAuditMigration.test.js` | Metadata bounded to 16 KiB/depth/keys/strings, secret redaction, invalid fields rejected; DB constraints and redacted stored metadata verified | `cd backend && npx jest --runInBand src/__tests__/repoProfileEventService.test.js src/__tests__/repoProfileEventAuditMigration.test.js` |
| NFR2 | Backend unit + integration | `backend/src/__tests__/repoProfileEventAuditMigration.test.js`, `backend/src/__tests__/integration/repoProfileEventAuditMigration.test.js` | Migration 101 registered after 098, applies/rolls back on real PG, trigger/constraints restored/removed and FKs safe | `cd backend && npx jest --runInBand src/__tests__/repoProfileEventAuditMigration.test.js` |
| NFR3 | Backend unit/config | `backend/src/__tests__/repoProfileEventService.test.js`, `backend/src/__tests__/envValidation.test.js`, `backend/src/__tests__/composeEnvExampleParity.test.js` | Safe default/clamped env config, startup validation and Compose/.env.example forwarding | `cd backend && npx jest --runInBand src/__tests__/repoProfileEventService.test.js src/__tests__/envValidation.test.js src/__tests__/composeEnvExampleParity.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | none | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `2d341df5` | `bash scripts/verify-local.sh` passed (backend 295 suites / 3939 tests, frontend 94 files / 908 tests, contract 42, agent 1773 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-169` 8/8 passed; targeted real-PG integration `repoProfileEventAuditMigration` + `repoProfileEventAudit` + `repoProfiles` 21/21 passed; planning checks passed | PR #658 in review; tests passed |
