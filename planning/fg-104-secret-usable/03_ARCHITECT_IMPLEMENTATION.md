# 03 — Implementation (fg-104)

## Plan

1. Add `currentSecretUsable` to both service responses via `decryptable()`.
2. Add it to the schemas and regenerate the spec/client.
3. Normalize it in the manual client and add the card warning.
4. Cover corrupt/missing/valid reads, rotate, normalization and card presence.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | `currentSecretUsable` on read/rotate. |
| `backend/src/api/openapi-spec.js` | MODIFY | Field on both schemas. |
| `backend/src/api/git.js` | MODIFY | Response descriptions. |
| `backend/src/api/openapi-generated.json` | MODIFY (generated) | Regenerated spec. |
| `frontend/src/api/generated/models/GitWebhookInfo.ts` | MODIFY (generated) | Field. |
| `frontend/src/api/generated/models/GitWebhookSecret.ts` | MODIFY (generated) | Field. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY (generated) | Description. |
| `frontend/src/api/git.ts` | MODIFY | Type and camel/snake normalization. |
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Warning row. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | FR1 unit assertions. |
| `frontend/src/__tests__/git.test.js` | MODIFY | Normalization. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | FR2 card tests. |
| `planning/fg-104-secret-usable/*` | CREATE | This suite. |

Lane size: **12 code files / 106 changed lines** (4 generated artifacts); planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + spec | `gitWebhooks.test.js`, `openapiGitWebhookContract.test.js` | missing/corrupt → false, valid → true, keys match | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/openapiGitWebhookContract.test.js --runInBand` |
| FR2 | Frontend | `webhookSettings.test.ts`, `git.test.js` | warning on false; none on true/absent; camel/snake normalization | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts src/__tests__/git.test.js` |
| NFR1 | Backend + frontend | all four | no secret fields; existing contract preserved | same commands |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of corrupt/missing/valid reads, rotate, normalization, the card and the generated diff. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `b0fcae97` | Backend 201 suites / 2856 tests (webhook 37, contract 6); frontend 72 files / 695 tests; typecheck/build clean; lint 0 errors | Read/rotate expose `currentSecretUsable`; the card warns only when the configured secret cannot be decrypted; older payloads stay silent. |
