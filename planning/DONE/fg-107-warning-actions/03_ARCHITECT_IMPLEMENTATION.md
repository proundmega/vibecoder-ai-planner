# 03 — Implementation (fg-107)

## Plan

1. Return `null` for `currentSecretUsable` when the current secret is absent.
2. Mark the schema nullable and regenerate the spec/client.
3. Add one action row to the card that reuses `rotate()`.
4. Cover absence/null, the action visibility and the rotate-clears-warning flow.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Nullable current usability; rotation clears an undecryptable previous. |
| `backend/src/api/openapi-spec.js` | MODIFY | Nullable field. |
| `backend/src/api/git.js` | MODIFY | Response description. |
| `backend/src/api/openapi-generated.json` | MODIFY (generated) | Regenerated spec. |
| `frontend/src/api/generated/models/GitWebhookInfo.ts` | MODIFY (generated) | Nullable field. |
| `frontend/src/api/generated/models/GitWebhookSecret.ts` | MODIFY (generated) | Nullable field. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY (generated) | Description. |
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | Action row. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | Absence → null; rotation self-heal. |
| `backend/src/__tests__/openapiGitWebhookContract.test.js` | MODIFY | Nullable schema assertions. |
| `backend/src/__tests__/integration/gitWebhookRotationGrace.integration.test.js` | MODIFY | Real-PG absence and self-heal assertions. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | FR2 action and flow. |
| `planning/fg-107-warning-actions/*` | CREATE | This suite. |

Lane size: **12 code files / 146 changed lines** (4 generated artifacts); planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG + spec | `gitWebhooks.test.js`, rotation integration, `openapiGitWebhookContract.test.js` | absent → null, corrupt → false, valid → true; nullable schema; rotation drops an undecryptable previous | unit + integration + contract commands |
| FR2 | Frontend | `webhookSettings.test.ts` | action only with a warning, hidden when usable/unknown, disabled while pending; click rotates and clears both | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts` |
| NFR1 | Backend + frontend | all | no secret fields; disabled while rotating | same commands |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of absence → null, action visibility and the rotate-clears-warning flow. | — | — |
| 1 | independent reviewer | B1: the real-PG suite still expected `false` for an absent current secret (CI failure). B2: rotating a corrupt current left a corrupt previous, so the action did not clear the warning; the test mocked an impossible response. Non-blocking: nullable schema, hidden/disabled states and real-PG coverage were unasserted in places. | Updated the real-PG expectation; rotation now clears an undecryptable previous (unit + real-PG); added nullable-schema, hidden/disabled and real-PG coverage; corrected the matrix wording. | passed |
| 2 | post-merge reviewer | Non-blocking: the self-heal `UPDATE` matched by id only, so a concurrent rotation could be clobbered; a failed clear returned 500 after the secret had rotated. The separate action row is the intended single-action design. | Carried the two code nits into `fg-108` (#439); the merged behavior is unchanged here. | tracked |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `6f03e87d` + review fix | Backend 201/2859; real-PG rotation 7/7; frontend 72/699; typecheck/build clean; lint 0 errors | `currentSecretUsable` is null when absent; one rotate action appears with either warning, is hidden otherwise and disabled while pending, and clears both by dropping an undecryptable previous. |
| 2026-12-06 | `957b3ab9` | Merged master 201 suites / 2861 tests (PR head `0a9a823c`: 201/2859); real-PG rotation 7/7; frontend 72/699; typecheck/build/lint clean | Merged as #437; closes `fg-104` D1/D2. Post-merge nits (self-heal race, failed-clear 500) are tracked in `fg-108` (#439). |
