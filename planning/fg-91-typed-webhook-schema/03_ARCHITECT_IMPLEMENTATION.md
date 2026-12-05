# 03 — Implementation (fg-91)

## Plan

1. Add `GitWebhookInfo`/`GitWebhookSecret` component schemas.
2. Reference them from the read/rotate 200 `data` responses.
3. Regenerate the tracked spec and frontend client.
4. Lock the schema/payload parity with a contract test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/api/openapi-spec.js` | MODIFY | Two webhook component schemas. |
| `backend/src/api/git.js` | MODIFY | Read/rotate 200 content refs. |
| `backend/src/api/openapi-generated.json` | MODIFY (generated) | Regenerated spec. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY (generated) | Typed return values. |
| `frontend/src/api/generated/models/GitWebhookInfo.ts` | CREATE (generated) | Read model. |
| `frontend/src/api/generated/models/GitWebhookSecret.ts` | CREATE (generated) | Rotate model. |
| `frontend/src/api/generated/index.ts` | MODIFY (generated) | Model exports. |
| `backend/src/__tests__/openapiGitWebhookContract.test.js` | CREATE | Parity and route-ref regression tests. |

Lane size: **8 code files (5 generated artifacts)**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend spec + service | `openapiGitWebhookContract.test.js` | read keys equal the schema; nullable date-time; no snake_case | `cd backend && npx jest src/__tests__/openapiGitWebhookContract.test.js --runInBand` |
| FR2 | Backend spec | same | rotate keys/secret and both 200 route refs | same |
| NFR1 | Backend + generated client | same, `gitWebhooks.test.js`, frontend typecheck | payload unchanged, no secret in read, client typechecks | same + `cd frontend && npm run typecheck` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | Pending self-check. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | Pending | Pending | Pending |
