# 01 — Requirement (fg-176)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), deferred table (`00`).

## Problem

Core AUTH-2 personal/CI API tokens already shipped on `master`: migration
`095_user_api_tokens`, `UserApiTokenService`, `/api/v1/user/api-tokens`
create/list/revoke routes, auth-middleware PAT authentication with read/write
scopes, and unit/route/real-PG tests. Three lifecycle gaps remain:

1. An owner cannot rotate/refresh a token without manually creating a second
   token and revoking the old one, with no atomic single-winner guarantee and no
   lineage metadata.
2. There is no frontend account/settings surface to list, create, rotate or
   revoke personal API tokens or to copy a one-time raw value safely.
3. `TOKEN_EXPIRY_HOURS` is already retired in favor of `TOKEN_EXPIRY_MINUTES`,
   but `TOKEN_EXPIRY_MINUTES` is not validated (non-numeric/zero/negative values
   silently fall back or produce unusable JWTs, and unbounded values are
   accepted). fg-53 D1 still records the combined PAT/refresh/expiry gap.

This suite closes those remaining lifecycle gaps without rebuilding AUTH-2.

## Goals

1. Add an owner-only, login-JWT-only token rotation action that atomically
   mints a replacement with the original bounded scopes, revokes the old token,
   and returns the new raw token once.
2. Make rotation concurrency-safe and single-winner, with audit lineage
   metadata (`rotated_from_id`, `replacedByTokenId`) and no raw-token storage.
3. Provide account settings UI to list token metadata/status, create with
   bounded scopes/expiry, reveal/copy once, rotate and revoke with confirmation.
4. Validate and document the configurable JWT session lifetime fail-closed.
5. Keep OpenAPI JSDoc, generated spec/client and contract tests current.

## Non-goals

- Rebuilding AUTH-2 create/list/revoke or PAT authentication (already shipped).
- OAuth/OIDC user login, long-lived browser sessions, or refresh-token cookies.
- New token scopes beyond the existing `read`/`write`, or PAT-managed token
  administration.
- Rate-limit changes, token cleanup jobs, or password/account management.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Only a login JWT owns token management; PATs stay blocked by `requireJwtSession`. | A rotation route could be reachable with a PAT and allow token chaining. | `backend/src/middleware/auth.js`, route/authorization tests. | validated |
| A2 | Existing `user_api_tokens` hash/prefix/scope/expiry/revocation columns remain the source of truth; rotation only needs lineage. | A broader schema rewrite would be required. | Migration 095 plus additive migration 103. | validated |
| A3 | `TOKEN_EXPIRY_MINUTES` is the effective setting and `TOKEN_EXPIRY_HOURS` is retired. | Docs/config would disagree with runtime. | `retiredConfigCleanup.test.js`, `envValidation.js`, `auth.js`. | validated |
| A4 | Existing frontend has no account settings area; a `/settings` route is additive and guarded by `requiresAuth`. | A new page could duplicate an existing settings surface. | `frontend/src/router/index.ts`, `App.vue`. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `POST /api/v1/user/api-tokens/:tokenId/rotate` requires a login JWT (PAT → 403) and owner ownership (foreign/missing → 404). For an active owned token it atomically inserts a replacement with the same scopes, a renewed bounded expiry (explicit `expiresInDays` 1–365 or original lifetime clamped 1–365, default 30) and `rotated_from_id`, revokes the old token, and returns `{ token, apiToken, replacedToken }` with the raw token only at top level. Already-revoked/rotated/expired tokens return 409 (`TOKEN_REVOKED`/`TOKEN_EXPIRED`), invalid expiry returns 400, and failed operations roll back. | Service/route unit tests and real-PG integration tests cover success, scope preservation/no escalation, expiry bounds/default, 404/409/400/403 paths, rollback and concurrent rotation. |
| FR2 | Migration `103_user_api_token_rotation.sql` adds nullable `rotated_from_id` with FK to `user_api_tokens(id)` and a unique partial index guaranteeing at most one replacement per token, with a rollback sibling; `apply.js` registers it at the end of the array after upstream migrations through 108. List/rotation metadata exposes `rotatedFromId` and `replacedByTokenId`, and only hash/prefix are stored. | Migration unit test, migration apply/rollback check, real-PG lineage/concurrency test, service metadata assertions. |
| FR3 | The frontend exposes an account settings route/panel that lists token name, prefix, scopes, created/last-used/expiry timestamps and Active/Expired/Revoked/Rotated status; creates tokens with validated name/scopes/1–365 expiry and one-time reveal/copy; rotates active tokens with confirmation; revokes non-revoked tokens with confirmation; shows list/action/form errors and refreshes after mutations. | Vitest API-client and component/view tests cover list/statuses, create validation/reveal/copy/dismiss, rotate/revoke confirmation and errors, empty/error states and accessibility labels. |
| FR4 | `TOKEN_EXPIRY_MINUTES` is validated by `envValidation` (integer 1–10080, default 30), resolved fail-closed by auth token signing (`auth.js` login/register) with no silent fallback for invalid values, documented in README, and the retired `TOKEN_EXPIRY_HOURS` name stays absent; fg-53 D1 is reconciled. | `envValidation.test.js`, `sessionExpiry.test.js`, `retiredConfigCleanup.test.js`; fg-53 deferred register updated. |
| FR5 | OpenAPI JSDoc documents typed inline token metadata/created/rotation/revoked response schemas plus the rotate route; tracked `openapi-generated.json` and frontend generated client are regenerated and contract-tested. | `userApiTokenOpenapi.test.js`, `scripts/check-generated-api.sh`, generated-types import test. |
| NFR1 | Rotation and token management preserve security: no raw token in storage/list/logs/responses except the one-time create/rotate field, no scope escalation, no cross-user access, single-winner concurrency, PAT management blocked, and existing create/list/revoke/authenticate behavior unchanged. | Security/regression assertions across backend service/route/integration and frontend tests; full backend/frontend suites green. |
| NFR2 | Changes remain backward-compatible and repository gates clean: additive migration/rollback, default 30-minute JWT unchanged, strict TypeScript/lint/build/planning/matrix checks pass. | Full local verification commands recorded in `03`; planning checks and `git diff --check` clean. |

## In scope

- Backend rotation service/route/validator, migration 103 + rollback, JWT expiry
  validation, OpenAPI spec/client generation.
- Frontend token API client, account settings view/panel, router/nav entry.
- Regression tests, planning suite and index/deferred reconciliation.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Additive `POST /api/v1/user/api-tokens/:tokenId/rotate`; existing list/create/revoke responses gain `rotatedFromId`/`replacedByTokenId`, with typed JSDoc and regenerated artifacts. | `backend/src/api/userApiTokens.js`, `backend/src/api/openapi-generated.json` |
| Database/migrations | Additive migration 103 column + unique partial index with rollback. | `backend/src/migrations/103_user_api_token_rotation.sql` |
| Frontend | New `/settings` account route/nav link, `AccountSettings.vue`, `ApiTokensPanel.vue`, `api/userApiTokens.ts`, regenerated client. | `frontend/src/views/AccountSettings.vue`, `frontend/src/components/ApiTokensPanel.vue` |
| Permissions/auth | Token management stays login-JWT-only; owner scoping enforced; PAT auth unchanged. | `requireJwtSession`, service ownership predicates |
| Background jobs/external calls | None. | n/a |
| Session configuration | `TOKEN_EXPIRY_MINUTES` validated at startup and sign time; README range documented. | `backend/src/utils/envValidation.js`, `backend/src/utils/sessionExpiry.js` |
| Downstream tickets | Closes fg-53 D1 remaining PAT refresh/UI/expiry validation gap; fg-53 stays otherwise unchanged. | `planning/DONE/fg-53-agent-enrollment/00_ARCHITECT_CHECKLIST.md` |
| Rollback | Revert code/docs; migration 103 rollback drops only the lineage index/column without touching existing tokens. | `103_user_api_token_rotation_rollback.sql` |
