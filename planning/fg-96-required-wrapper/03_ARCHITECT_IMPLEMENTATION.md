# 03 — Implementation (fg-96)

## Plan

1. Mark `success` and `data` required on both webhook 200 schemas.
2. Regenerate the tracked spec and frontend client.
3. Assert the required set in the webhook contract test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/api/git.js` | MODIFY | `required: [success, data]` on both 200 wrappers. |
| `backend/src/api/openapi-generated.json` | MODIFY (generated) | Regenerated spec. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY (generated) | Non-optional `success`/`data`. |
| `backend/src/__tests__/openapiGitWebhookContract.test.js` | MODIFY | FR1 required-set assertions. |
| `planning/fg-96-required-wrapper/*` | CREATE | This suite. |

Lane size: **4 code files (2 generated artifacts)**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend spec + generated client | `openapiGitWebhookContract.test.js` | both 200 wrappers require data and success; generated diff is non-optional | `cd backend && npx jest src/__tests__/openapiGitWebhookContract.test.js --runInBand` |
| NFR1 | Backend + frontend | same, `gitWebhooks.test.js`, frontend typecheck | payloads unchanged, spec parity, client typechecks | same + `cd frontend && npm run typecheck` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | Pending self-check. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | Pending | Pending | Pending |
