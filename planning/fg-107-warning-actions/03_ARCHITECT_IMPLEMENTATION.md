# 03 — Implementation (fg-107)

## Plan

1. Return `null` for `currentSecretUsable` when the current secret is absent.
2. Mark the schema nullable and regenerate the spec/client.
3. Add one action row to the card that reuses `rotate()`.
4. Cover absence/null, the action visibility and the rotate-clears-warning flow.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Nullable current usability. |
| `backend/src/api/openapi-spec.js` | MODIFY | Nullable field. |
| `backend/src/api/git.js` | MODIFY | Response description. |
| `backend/src/api/openapi-generated.json` | MODIFY (generated) | Regenerated spec. |
| `frontend/src/api/generated/models/GitWebhookInfo.ts` | MODIFY (generated) | Nullable field. |
| `frontend/src/api/generated/models/GitWebhookSecret.ts` | MODIFY (generated) | Nullable field. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY (generated) | Description. |
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Action row. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | Absence → null. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | FR2 action and flow. |
| `planning/fg-107-warning-actions/*` | CREATE | This suite. |

Lane size: **10 code files / 78 changed lines** (4 generated artifacts); planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + spec | `gitWebhooks.test.js`, `openapiGitWebhookContract.test.js` | absent → null, corrupt → false, valid → true | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/openapiGitWebhookContract.test.js --runInBand` |
| FR2 | Frontend | `webhookSettings.test.ts` | action on either warning; click rotates and clears | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| NFR1 | Backend + frontend | all | no secret fields; disabled while rotating | same commands |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of absence → null, action visibility and the rotate-clears-warning flow. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `6f03e87d` | Backend 201 suites / 2859 tests (webhook 38, contract 6); frontend 72 files / 698 tests; typecheck/build clean; lint 0 errors | `currentSecretUsable` is null when absent; one rotate action appears with either warning and clears it on success. |
