# 02 — Design (fg-176)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| PAT table/service/routes | Yes | `backend/src/migrations/095_user_api_tokens.sql`, `services/UserApiTokenService.js`, `api/userApiTokens.js`, `middleware/auth.js` | Create/list/revoke only; no rotation or lineage. |
| PAT UI | No | no frontend callers beyond generated `AuthService` | No account settings screen or hand-written client; generated client had untyped endpoints. |
| Token persistence | Hashed | `token_hash CHAR(64) UNIQUE`, `token_prefix`, scopes CHECK, expiry, revoked/last-used | No `rotated_from_id`/lineage; no DB-level single-rotation guard. |
| Session expiry | Configurable | `backend/src/auth.js`, `envValidation.js` | Reads `TOKEN_EXPIRY_MINUTES` via `parseInt \|\| 30`; invalid/zero/negative/overflow values not fail-closed; README lacks range. `TOKEN_EXPIRY_HOURS` already retired. |
| OpenAPI/generated | Partial | `userApiTokens.js` JSDoc, `openapi-spec.js` | Routes had no typed response schemas and no rotate path/schema. |
| Frontend navigation | General account | `App.vue`, `router/index.ts` | No `/settings` or account link. |

## Design summary

Rotation extends `UserApiTokenService` with a single transaction:
`BEGIN` → `SELECT ... WHERE id = $1 AND user_id = $2 FOR UPDATE` → validate
ownership/revoked/expiry → `INSERT` replacement with copied scopes, generated
prefix/hash and `rotated_from_id = old.id` → `UPDATE old SET revoked_at =
COALESCE(revoked_at, NOW())` → `COMMIT`. The route validates an optional
`expiresInDays` (1–365) and passes only that field; scopes/name always come from
the stored row, so callers cannot escalate scopes. If `expiresInDays` is omitted,
the new expiry is the original token's lifetime rounded to days and clamped to
1–365 (fallback 30). On any error the transaction rolls back and the client
releases; unique-violation `23505` on `idx_user_api_tokens_rotated_from` maps to
409 `TOKEN_REVOKED`. Concurrent rotations therefore have exactly one winner;
the loser sees the revoked token after the lock releases and gets 409 without a
second raw token.

`list()` adds `t.rotated_from_id` and a correlated subquery selecting the newest
child `replaced_by_token_id`, so `formatToken()` returns lineage metadata and the
UI derives `Rotated` vs `Revoked`. Create/revoke `RETURNING` include
`rotated_from_id`; the rotate response explicitly sets `replacedByTokenId` on
the returned `replacedToken`.

Frontend adds `frontend/src/api/userApiTokens.ts` wrapping existing `client.ts`
helpers, `ApiTokensPanel.vue` embedded in `views/AccountSettings.vue` at
`/settings` with an Account nav link. The panel keeps the raw token only in
memory, tracks it by the created/rotated token id (not name), clears it on
dismiss/unmount or when that same token id is revoked, copies via
`navigator.clipboard` with a manual-select fallback, and requires an inline
confirmation step before rotate or revoke.

Session expiry adds `utils/sessionExpiry.js` (`getTokenExpiryMinutes(env)`
defaulting blank/unset to 30, accepting plain digits 1–10080 and throwing
`ValidationError` otherwise). `auth.js` calls it when signing login/register
JWTs; `envValidation.js` registers the same bounds for startup. README documents
the range; `TOKEN_EXPIRY_HOURS` stays retired.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Single data-modifying CTE SQL for rotation | One round trip, atomic | Cannot distinguish 404 vs revoked/expired messages cleanly and hard to express lineage+revoke response | Rejected; explicit transaction with row lock is clearer and testable. |
| Client-side rotate = create + revoke | No backend change | Non-atomic, leaves orphan token on failure, scope/expiry mismatch, race can mint two replacements | Rejected. |
| Delete old token row on rotation | Simpler list | Loses audit/revocation metadata and breaks hash uniqueness history | Rejected; revoke + `rotated_from_id`. |
| Store idempotency key/raw response for rotation replay | Retry returns same token | Violates hash/prefix-only storage or needs encrypted raw secret retention | Rejected; second attempt returns 409 and cannot recover the raw token, which is shown once. |
| Allow request scopes on rotate | Flexible | Scope escalation/proliferation | Rejected; replacement copies stored scopes exactly. |

## Data model & migrations

Migration `103_user_api_token_rotation.sql`:

- `ALTER TABLE user_api_tokens ADD COLUMN IF NOT EXISTS rotated_from_id BIGINT REFERENCES user_api_tokens(id) ON DELETE SET NULL;`
- `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_api_tokens_rotated_from ON user_api_tokens(rotated_from_id) WHERE rotated_from_id IS NOT NULL;`

Rollback `103_user_api_token_rotation_rollback.sql` drops the index then the
column only. Existing rows have `rotated_from_id = NULL`.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| POST | `/api/v1/user/api-tokens/:tokenId/rotate` | Login JWT only (`verifyToken`, `requireJwtSession`); owner match | Optional `{ expiresInDays?: 1..365 }` | 201 `{ success: true, data: { token, apiToken, replacedToken } }` | 400 invalid expiry/id; 403 PAT; 404 missing/foreign; 409 revoked/rotated/expired |
| GET/POST/DELETE | `/api/v1/user/api-tokens...` | Login JWT only, owner | Unchanged | Token metadata now includes `rotatedFromId`/`replacedByTokenId`; raw token only on create/rotate | Unchanged |

Route JSDoc inlines the typed token metadata, created, rotation and revoke
response schemas (including lineage fields) plus the rotate route/request;
`openapi-generated.json` and the frontend generated client are refreshed.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Two rotations race | Concurrent POSTs for same token | Row lock serializes; unique partial index backstop | One commits, other returns 409; real-PG race test, unique-violation unit test | Retry only with the winning raw token; loser must create/rotate a new token |
| Rotation fails mid-transaction | Insert/update error | Catch rolls back transaction and releases client | Rollback assertions in service tests; no orphan token | Retry with an active token |
| Token already revoked/expired | Stale UI/retry | Service checks row state inside lock | 409 `TOKEN_REVOKED`/`TOKEN_EXPIRED`, no insert | Refresh token list |
| Foreign token id | Another user's id guessed | Ownership predicate in SELECT | 404, no token disclosure | None |
| Invalid `expiresInDays` | Bad request/body | Joi + service normalization | 400 before transaction | Correct value 1–365 |
| Raw token lost after reveal | Client closes/dismisses | One-time in-memory reveal | UI warns and allows copy before dismiss; token remains usable until revoked/rotated | Rotate or revoke from settings |
| Invalid `TOKEN_EXPIRY_MINUTES` | Bad env value | Startup `validateEnv` invalid report; sign-time `ValidationError` | Fail closed; tests for non-digit/range/overflow. If startup validation is bypassed, `auth.js` throws before `jwt.sign`, so the existing login/register error handlers return an error without issuing a token (login 401, register 400); no separate route handling is needed | Set integer 1–10080 or unset for 30 |
| Clipboard unavailable | Browser permission/API missing | `navigator.clipboard?.writeText` check | Manual-select fallback message; readonly input remains selectable | Copy manually |

## Security considerations

- Authentication/authorization: rotate route sits under the existing router-level
  `verifyToken, requireJwtSession`; PATs remain 403. Ownership is enforced in
  SQL (`WHERE id = $1 AND user_id = $2`) inside the lock.
- Token secrecy: only SHA-256 hash and 12-char prefix are persisted; raw token
  exists in the create/rotate response and UI memory only, never logs,
  localStorage or list responses/tests assert JSON never includes raw/hash.
- Scope integrity: rotation copies stored scopes and re-validates through
  `normalizeScopes`; request scopes are ignored/rejected by the bounded schema.
- Concurrency/integrity: row lock + unique partial index ensure single winner;
  all-or-nothing rollback.
- Expiry: rotation re-checks expiry; configured JWT lifetime is bounded and
  fail-closed.
- Error handling: 404 for foreign tokens avoids existence disclosure; 409
  carries whether revoked/expired without token material.

## Performance

- Rotation is a short three-statement transaction on an indexed primary key;
  concurrency serializes only per token row. List metadata adds one indexed
  correlated subquery per user row (index on `rotated_from_id`). No pagination
  change needed for typical per-user token counts.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Rotation replay expectation | Client retry after timeout may not get same raw token | Documented 409 single-winner behavior; UI reloads list and prompts for active token |
| Old lifetime computation with clock skew | Rounded day count could be 0/>365 | Clamp 1..365 and fallback 30 when dates invalid |
| Existing tokens before migration | `rotated_from_id` null | Nullable column; `formatToken` defaults null; no backfill needed |
| Generated API artifacts stale | CI fails | Regenerate spec/client and run `scripts/check-generated-api.sh` |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Rotate transaction/concurrency | Could mint duplicate replacements or leak raw token | Service tests + real-PG concurrent rotation test; inspect SQL params |
| Auth boundary | PAT could mint/rotate PATs | Route tests for PAT 403 and foreign 404 |
| Migration safety | Additive/rollback and registration order | `userApiTokensMigration.test.js`, disposable-PG apply/rollback |
| Raw token exposure | Logs/list/storage | Assertions no hash/raw in list/responses; UI clears reveal |
| JWT expiry change | Existing default/session behavior | `sessionExpiry.test.js`, `envValidation.test.js`, `retiredConfigCleanup.test.js` |

## Rollout

Additive backend route/migration/metadata and additive UI route/nav. Existing
create/list/revoke and default 30-minute JWT behavior are unchanged; migration
103 is safe to apply before or with the code. Rollback: revert code/docs; run
`103_user_api_token_rotation_rollback.sql` only if the lineage column/index must
be removed (existing tokens keep working).
