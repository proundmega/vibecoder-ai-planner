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

Lane size: **4 code files / 26 changed lines** (2 generated artifacts); planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend spec + generated client | `openapiGitWebhookContract.test.js` | both 200 wrappers require data and success; generated diff is non-optional | `cd backend && npx jest src/__tests__/openapiGitWebhookContract.test.js --runInBand` |
| NFR1 | Backend + frontend | same, `gitWebhooks.test.js`, frontend typecheck | payloads unchanged, spec parity, client typechecks | same + `cd frontend && npm run typecheck` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the required set, the generated diff and the unchanged runtime wrapper. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `28945183` | Backend 200 suites / 2843 tests (contract 6); frontend 72/692; typecheck clean; lint 0 errors | Both webhook 200 wrappers require success/data; the regenerated client returns non-optional data; payloads unchanged. |
| 2026-12-05 | `d6699377` | Jenkins PR-412; backend 200/2843 at the merge; frontend 72/692; lint 0 errors | Merged as #412 (head `2d23cab8`); closes `fg-92` D2. D1 (repo-wide wrapper) remains open. |
