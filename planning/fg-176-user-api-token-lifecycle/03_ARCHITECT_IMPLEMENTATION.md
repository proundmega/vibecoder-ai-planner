# 03 — Implementation (fg-176)

## Plan

1. Add additive migration 103 (rotation lineage + unique partial index) with
   rollback and registration; extend service with atomic `rotate` and lineage
   metadata — verify targeted Jest tests.
2. Add validated rotate route + Joi schema, typed OpenAPI schemas/JSDoc,
   regenerate spec/client — verify route/OpenAPI/generated-artifact checks.
3. Validate `TOKEN_EXPIRY_MINUTES` fail-closed in env/auth and document it;
   add regression tests and reconcile fg-53 D1.
4. Add frontend token API client, account settings panel/view/route/nav with
   one-time reveal/copy, rotate/revoke confirmation and Vitest coverage.
5. Run real-PG migration/integration checks, full local verification, planning
   checks and matrix; open PR for review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/103_user_api_token_rotation.sql` | CREATE | Add `rotated_from_id` FK and unique partial index. |
| `backend/src/migrations/103_user_api_token_rotation_rollback.sql` | CREATE | Drop index and column only. |
| `backend/src/migrations/apply.js` | MODIFY | Register migration 103 at the end of the array after upstream migrations through 108. |
| `backend/src/services/UserApiTokenService.js` | MODIFY | Add transactional single-winner `rotate`, lineage metadata in list/format, scope preservation, bounded default/override expiry. |
| `backend/src/api/userApiTokens.js` | MODIFY | Add owner/JWT-only rotate route and typed inline OpenAPI response schemas/JSDoc. |
| `backend/src/validators/userApiTokens.js` | MODIFY | Add bounded `rotateApiTokenSchema`. |
| `backend/src/utils/sessionExpiry.js` | CREATE | Validate `TOKEN_EXPIRY_MINUTES` (1–10080, default 30, fail-closed). |
| `backend/src/auth.js` | MODIFY | Use validated expiry when signing login/register JWTs. |
| `backend/src/utils/envValidation.js` | MODIFY | Register `TOKEN_EXPIRY_MINUTES` bounds at startup. |
| `backend/src/__tests__/userApiTokenService.test.js` | MODIFY | FR1/NFR1 rotation/rollback/race/security unit tests. |
| `backend/src/__tests__/userApiTokensRoute.test.js` | MODIFY | FR1 route success/validation/conflict/ownership/PAT tests. |
| `backend/src/__tests__/userApiTokensMigration.test.js` | MODIFY | FR2 migration registration/rollback assertions. |
| `backend/src/__tests__/integration/userApiTokens.integration.test.js` | MODIFY | FR1/FR2 real-PG lineage, reuse/foreign/expired and concurrent rotation tests. |
| `backend/src/__tests__/sessionExpiry.test.js` | CREATE | FR4 expiry config and auth-signing tests. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | FR4 bounds test case. |
| `backend/src/__tests__/userApiTokenOpenapi.test.js` | CREATE | FR5 OpenAPI schema/route/generated snapshot contract tests. |
| `frontend/src/api/userApiTokens.ts` | CREATE | FR3 typed token CRUD/rotate client using existing `client.ts`. |
| `frontend/src/components/ApiTokensPanel.vue` | CREATE | FR3 list/create/reveal/copy/rotate/revoke UI with confirmations and accessibility. |
| `frontend/src/views/AccountSettings.vue` | CREATE | FR3 account settings host view. |
| `frontend/src/router/index.ts`, `frontend/src/App.vue` | MODIFY | Add auth-guarded `/settings` route and Account nav link. |
| `frontend/src/__tests__/apiTokensPanel.test.ts`, `userApiTokensApi.test.ts` | CREATE | FR3/NFR1 component/view/API tests. |
| `frontend/src/api/generated/**`, `backend/src/api/openapi-generated.json` | MODIFY | Regenerated OpenAPI artifacts. |
| `README.md` | MODIFY | Document `TOKEN_EXPIRY_MINUTES` 1–10080 range. |
| `planning/fg-176-user-api-token-lifecycle/` | CREATE | Planning suite 00–03. |
| `planning/DONE/fg-53-agent-enrollment/00_ARCHITECT_CHECKLIST.md` | MODIFY | Reconcile fg-53 D1 to fg-176. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add fg-176 in-review index rows. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/API | `backend/src/__tests__/userApiTokenService.test.js`, `backend/src/__tests__/userApiTokensRoute.test.js` | Atomic rotation, scope preservation/no escalation, expiry bounds, 400/403/404/409, rollback, race mapping | `cd backend && npx jest --runInBand src/__tests__/userApiTokenService.test.js src/__tests__/userApiTokensRoute.test.js` |
| FR2 | Backend migration/real PG | `backend/src/__tests__/userApiTokensMigration.test.js`, `backend/src/__tests__/integration/userApiTokens.integration.test.js` | Migration registration/rollback, lineage metadata, real-PG single-winner concurrency | `cd backend && npx jest --runInBand src/__tests__/userApiTokensMigration.test.js src/__tests__/userApiTokenService.test.js` (real-PG integration separately with disposable PostgreSQL: cd backend && npm run test:integration -- --runInBand src/__tests__/integration/userApiTokens.integration.test.js) |
| FR3 | Frontend unit | `frontend/src/__tests__/apiTokensPanel.test.ts`, `frontend/src/__tests__/userApiTokensApi.test.ts` | List/status metadata, create validation/reveal/copy/dismiss, rotate/revoke confirmation/errors, API paths | `cd frontend && npx vitest run src/__tests__/apiTokensPanel.test.ts src/__tests__/userApiTokensApi.test.ts` |
| FR4 | Backend config/auth | `backend/src/__tests__/sessionExpiry.test.js`, `backend/src/__tests__/envValidation.test.js`, `backend/src/__tests__/retiredConfigCleanup.test.js` | Expiry bounds/default/fail-closed, auth signing uses value, retired name absent | `cd backend && npx jest --runInBand src/__tests__/sessionExpiry.test.js src/__tests__/envValidation.test.js src/__tests__/retiredConfigCleanup.test.js` |
| FR5 | Backend OpenAPI/artifacts | `backend/src/__tests__/userApiTokenOpenapi.test.js`, `backend/src/__tests__/generatedApiArtifacts.test.js` | Typed schemas/route contract, live spec equals tracked artifact, generated client fresh | `cd backend && npx jest --runInBand src/__tests__/userApiTokenOpenapi.test.js src/__tests__/generatedApiArtifacts.test.js` |
| NFR1 | Backend/frontend regression | Backend service/route/integration tests and frontend panel tests above | No raw token/hash in list/storage, PAT 403, owner-only, unchanged create/list/revoke/auth | `cd backend && npm test` |
| NFR2 | Repository gates | `backend/src/__tests__/userApiTokenService.test.js`, `scripts/verify-local.sh`, planning checks, matrix | Full local verification, strict typecheck/lint/build, planning/matrix/claim checks, clean diff | `bash scripts/verify-local.sh` |

The FR2 real-PG command is run separately with a disposable PostgreSQL because
the matrix runner's allowlist covers the unit/migration Jest config only; its
result is recorded in Results below.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Author self-check; independent reviewer pending | None recorded by author; PR left unmerged for coordinator/human review | — | Round 1 independent review completed; findings in next row |
| 1 | Independent reviewer | Blocking: `frontend/src/components/ApiTokensPanel.vue:175` cleared the one-time reveal by token name, so revoking an unrelated same-named token destroyed the unrecoverable raw token. Nonblocking: FR2 matrix command omitted the real-PG integration file; `00` in-review status-evidence checkbox was unchecked; login/register error handling for invalid expiry was undocumented. | Fixed in `26f38b47`: reveal tracks `created.apiToken.id`/`rotated.apiToken.id` and clears only when that id is revoked; Vitest regressions cover create + revoke other same-named token and rotate + revoke other same-named token (reveal remains) plus matching-id revoke (reveal clears). Docs updated: FR2/real-PG commands, `00` evidence checkboxes, `02` login/register fail-closed note and reveal-id design note. | Resolved; re-review pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `00028ed3` | Targeted backend `npx jest --runInBand` (`userApiTokenService`, `userApiTokensRoute`, `userApiTokensMigration`, `userApiTokenOpenapi`, `sessionExpiry`, `envValidation`: 6 suites / 97 tests); real disposable `pgvector/pgvector:pg17` PostgreSQL `userApiTokens.integration.test.js` 5/5 passed and migration 103 apply/rollback/reapply verified; frontend `npx vitest run` (`apiTokensPanel`, `userApiTokensApi`: 2 files / 11 tests), `npm run typecheck`, `npm run lint` passed | Passed; PR #669 in review |
| 2026-12-30 | `00028ed3` | `bash scripts/verify-local.sh` exit 0 (backend 295 suites / 3952 tests; frontend 96 files / 919 tests; contract 1 file / 45 tests; Java agent 1773 tests with 10 skipped; coverage, build, generated API artifacts, credential hygiene and planning checks clean) | Passed |
| 2026-12-30 | `00028ed3` | `node planning/verify-matrix.js --suite fg-176 --timeout 900` 7/7 requirements passed (7/7 commands); `node planning/check-planning.js`, `check-templates.js`, `check-claims.js` passed; `git diff --check` clean | PR #669 in review (unmerged; independent review pending) |
| 2026-12-30 | `26f38b47` (+ docs follow-up) | Round 1 fix: targeted backend `npx jest --runInBand` (8 suites / 107 tests) and full `npm test -- --runInBand` (295 suites / 3952 tests) passed; targeted frontend `npx vitest run` (`apiTokensPanel`, `userApiTokensApi`: 2 files / 13 tests including same-name create/rotate reveal regressions) and full `npx vitest run` (96 files / 921 tests) passed; `npm run typecheck`, `npm run lint` passed (0 errors; 18 pre-existing generated-client warnings); `bash scripts/verify-local.sh` exit 0 (backend/frontend coverage, build, contract, generated API artifacts, credential hygiene, planning and Java agent 1773 tests with 10 skipped); `node planning/check-planning.js`, `check-templates.js`, `check-claims.js` passed; `node planning/verify-matrix.js --suite fg-176 --timeout 900` 7/7 requirements passed (7/7 commands); `git diff --check` clean | Passed; PR #669 re-review pending |
| 2026-12-31 | `26f38b47` (rebased) | Rebased onto `master` after #661/#662/#663/#664/#665/#666/#673/#668; resolved `apply.js` (103 appended after upstream 099/101/102/107/104/109/108) and router conflicts (kept `/flow` and `/settings` routes); generated API artifacts check passed; `bash scripts/verify-local.sh --quick` passed (backend 331 suites / 4300 tests, frontend 113 files / 1030 tests, contract 51, env migration 92, policy 49 + clean, planning checks, credential hygiene, agent gate tests 30); real-PG `userApiTokens.integration.test.js` 5/5 on disposable pg17 after full migration apply; `git diff --check` clean | PR #669 rebased, unmerged |
