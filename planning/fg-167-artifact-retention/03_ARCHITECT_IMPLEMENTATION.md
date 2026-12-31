# 03 — Implementation (fg-167)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status
> (`00`).

## Plan

1. **Policy + migration** — add opt-in column/rollback, validate/persist/audit
   `artifactRetentionEnabled` with existing `artifactRetentionDays`, extend API
   docs and frontend privacy panel — verify targeted Jest/Vitest + migration
   integration.
2. **Bounded cleanup service/worker** — implement project-scoped class cleanup,
   safe attachment path/file deletion, partial failure isolation, audit counts,
   env-bounded worker startup/interval/shutdown — verify unit + real-PG cleanup
   integration.
3. **Docs/config/tests** — env validation, Compose/.env/README, OpenAPI/client
   generation, planning suite + index rows — verify full `verify-local.sh`,
   matrix, planning checks and generated API check.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/099_artifact_retention.sql` | CREATE | Add `artifact_retention_enabled` (default FALSE) and partial index to privacy policies. |
| `backend/src/migrations/099_artifact_retention_rollback.sql` | CREATE | Drop index and opt-in column. |
| `backend/src/migrations/apply.js` | MODIFY | Register 099 after 098. |
| `backend/src/services/HarnessPrivacyService.js` | MODIFY | Validate/persist/audit `artifactRetentionEnabled`; default false; keep existing retention/deletion/export behavior. |
| `backend/src/services/ArtifactRetentionService.js` | CREATE | Bounded project-scoped cleanup for attachments+files, QA evidence, repo validation outputs, eval reports, terminal checkpoints; audit counts; configurable worker. |
| `backend/src/index.js` | MODIFY | Start artifact retention worker and stop it in graceful shutdown. |
| `backend/src/api/harnessObservability.js` | MODIFY | Document artifact retention request fields on existing privacy PUT OpenAPI. |
| `backend/src/utils/envValidation.js` | MODIFY | Validate bounded `ARTIFACT_RETENTION_*` env settings. |
| `docker-compose.yml`, `.env.example`, `README.md` | MODIFY | Document/forward artifact retention worker config with safe defaults. |
| `backend/src/__tests__/harnessPrivacyService.test.js` | MODIFY | FR1 policy defaults/mapping/validation/bounds/persistence/audit tests. |
| `backend/src/__tests__/api-harness-observability.test.js` | MODIFY | FR1 route save + non-member denial for artifact retention. |
| `backend/src/__tests__/artifactRetention.test.js` | CREATE | FR2/FR3/NFR1 unit tests: config bounds, path containment, eligibility/batch/cap, partial failures, audit counts only, fail-closed, worker scheduling. |
| `backend/src/__tests__/integration/artifactRetentionMigration.test.js` | CREATE | NFR2/NFR3 real-PG migration apply/rollback/reapply and default false check. |
| `backend/src/__tests__/integration/artifactRetention.integration.test.js` | CREATE | FR3/NFR1/NFR3 real-PG cleanup eligibility, preservation, containment, cap, audit assertions. |
| `frontend/src/api/harnessObservability.ts` | MODIFY | Add `artifactRetentionEnabled` to privacy policy type. |
| `frontend/src/views/HarnessObservability.vue` | MODIFY | Add opt-in checkbox, bounded days input, load/save payload. |
| `frontend/src/__tests__/harnessObservabilityPrivacyRetention.test.js` | CREATE | FR4 load/save/bounds/error UI tests. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/HarnessService.ts` | MODIFY | Regenerated OpenAPI/client for privacy policy fields. |
| `planning/fg-167-artifact-retention/` | CREATE | Full planning suite `00`–`03`. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-167 index rows. |

## Dependencies

- fg-42 privacy policy/audit/API and fg-41 event store.
- fg-44/fg-58 workspace lifecycle boundary (not duplicated).

## Migration notes

- File: `099_artifact_retention.sql` + `099_artifact_retention_rollback.sql`
- Apply order: after `098_work_orchestration.sql` in `apply.js` (registered
  post-clean-cut; additive > 059 still runs on ledger-less post-cut DB).
- Backfill/rollback risk: no backfill; existing policy rows receive
  `artifact_retention_enabled = FALSE` so upgrade never deletes data. Rollback
  drops only the opt-in flag/index and leaves artifact data/policy days intact.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | backend unit/API + migration | `backend/src/__tests__/harnessPrivacyService.test.js`, `backend/src/__tests__/api-harness-observability.test.js`, `backend/src/__tests__/integration/artifactRetentionMigration.test.js` | Policy default/validation/bounds/persist/audit, privacy route admin/member/non-member, migration column | `cd backend && npx jest --runInBand src/__tests__/harnessPrivacyService.test.js src/__tests__/api-harness-observability.test.js` (real-PG migration file runs separately with backend npm run test:integration; see Results) |
| FR2 | backend unit + integration | `backend/src/__tests__/artifactRetention.test.js`, `backend/src/__tests__/integration/artifactRetention.integration.test.js` | Env bounds, enable-only selection, batch/cap/remainder, project rotation/truncation summary+audit, partial failure isolation, worker start/interval/stop/disable, cleanup eligibility/cap | `cd backend && npx jest --runInBand src/__tests__/artifactRetention.test.js` (real-PG cleanup controls/caps run separately with backend npm run test:integration; see Results) |
| FR3 | backend unit + integration | `backend/src/__tests__/artifactRetention.test.js`, `backend/src/__tests__/integration/artifactRetention.integration.test.js` | Path containment/traversal/symlink, all five classes, recent/active/other-project/opt-out preservation, missing file, file deletion containment, poison-row keyset pagination with batchSize 1 | `cd backend && npx jest --runInBand src/__tests__/artifactRetention.test.js` (real-PG cleanup/poison-row test runs separately with backend npm run test:integration; see Results) |
| FR4 | frontend unit | `frontend/src/__tests__/harnessObservabilityPrivacyRetention.test.js` | Load existing values, bounded controls/disabled state, save payload, error display | `cd frontend && npx vitest run src/__tests__/harnessObservabilityPrivacyRetention.test.js` |
| FR5 | backend unit + integration | `backend/src/__tests__/artifactRetention.test.js`, `backend/src/__tests__/integration/artifactRetention.integration.test.js`, `backend/src/__tests__/harnessPrivacyService.test.js` | Counts-only cleanup/truncation audit, existing audit row preserved, policy audit snapshot, existing privacy behavior | `cd backend && npx jest --runInBand src/__tests__/artifactRetention.test.js src/__tests__/harnessPrivacyService.test.js` (real-PG audit checks run separately with backend npm run test:integration; see Results) |
| NFR1 | backend unit/API/integration | `backend/src/__tests__/artifactRetention.test.js`, `backend/src/__tests__/api-harness-observability.test.js`, `backend/src/__tests__/integration/artifactRetention.integration.test.js` | Parameterised project-scoped SQL, fail closed top-level, disabled/no-policy preservation, route auth/membership | `cd backend && npx jest --runInBand src/__tests__/artifactRetention.test.js src/__tests__/api-harness-observability.test.js` (real-PG project isolation runs separately with backend npm run test:integration; see Results) |
| NFR2 | backend unit + migration | `backend/src/__tests__/artifactRetention.test.js`, `backend/src/__tests__/integration/artifactRetentionMigration.test.js` | Safe defaults/clamps, opt-in false migration default, forward/rollback/reapply | `cd backend && npx jest --runInBand src/__tests__/artifactRetention.test.js` (real-PG migration apply/rollback runs separately with backend npm run test:integration; see Results) |
| NFR3 | backend unit + integration | `backend/src/__tests__/artifactRetention.test.js`, `backend/src/__tests__/integration/artifactRetentionMigration.test.js`, `backend/src/__tests__/integration/artifactRetention.integration.test.js` | Unit service/containment tests plus real-PG migration and cleanup suites run separately via integration Jest config against disposable PostgreSQL | `cd backend && npx jest --runInBand src/__tests__/artifactRetention.test.js` (real-PG migration+cleanup suites run separately with backend npm run test:integration -- --runTestsByPath src/__tests__/integration/artifactRetentionMigration.test.js src/__tests__/integration/artifactRetention.integration.test.js against a disposable PostgreSQL; see Results) |
| NFR4 | backend/frontend regression + generated | `backend/src/__tests__/harnessPrivacyService.test.js`, `frontend/src/__tests__/harnessObservabilityApi.test.ts`, `frontend/src/__tests__/harnessObservabilityMember.test.js` | Existing privacy delete/export/audit/member tests, generated API check, full local verification | `cd backend && npx jest --runInBand src/__tests__/harnessPrivacyService.test.js` (full verify-local, frontend tests/typecheck and generated API check run separately; see Results) |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-check (PR #659; independent review pending) | None | n/a | pending |
| 1 | Independent review (PR #659) | [Medium] Project selection never advances/rotates and cap truncation is not reported/audited; [Medium] attachment cleanup head-of-line blocks on poison rows (`batchDeleted===0` break, batchSize 1 or >=batchSize failing rows); matrix listed real-PG files but commands only ran unit/frontend tests | Added persistent keyset project cursor (`project_id > cursor`) with maxProjects+1 truncation detection, summary fields (`projectsTruncated`, `maxProjects`, `nextProjectCursor`), log reporting and counts/cursor-only `artifact_retention_projects_truncated` audit; added `(created_at, id)` keyset attachment pagination with per-project cursor persisted across capped passes and reset at scan end; added unit rotation/truncation-audit and poison-row batchSize 1 regression tests plus real-PG poison-row test; corrected matrix commands/notes to separate unit and real-PG runs | Pending re-review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `658a9d83` | `bash scripts/verify-local.sh` full passed (backend 294 suites / 3937 tests + coverage 80.91% lines; frontend 95 files / 911 tests + coverage; contract 45; generated API clean; planning checks passed; Java agent 1773 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-167` 9/9 passed; real-PostgreSQL migration + cleanup integration 3/3 passed on disposable pgvector PG; `git diff --check` clean | PR #659 open for review; tests passed |
| 2026-12-30 | `22cead9b` | Fix round: backend `npm run lint` passed (0 errors, existing warnings), `npm test -- --runInBand` 294 suites / 3939 tests passed; frontend `npm run lint` passed (0 errors, existing warnings), `npm run typecheck` passed, `npm test -- --run` 95 files / 911 tests passed, `npm run build` passed; real-PostgreSQL `artifactRetention.integration.test.js` + `artifactRetentionMigration.test.js` 2 suites / 4 tests passed against disposable pgvector/pgvector:pg17 including new poison-row batchSize 1 test and migration apply/rollback/reapply; `node planning/check-planning.js`, `check-templates.js`, `check-claims.js`, their `node --test` suites, `verify-matrix.js --suite fg-167` 9/9 and dry-run, `scripts/check-generated-api.sh`, `git diff --check` passed | Round 1 blocking findings resolved; PR #659 updated |
