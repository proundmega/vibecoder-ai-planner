# 03 — Implementation (fg-104)

## Plan

1. Add `currentSecretUsable` and `previousSecretUsable` to both service
   responses via `decryptable()`.
2. Add them to the schemas and regenerate the spec/client.
3. Normalize them in the manual client and add the card warnings.
4. Cover corrupt/missing/valid reads, rotate, normalization and card presence.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Current/previous usability on read/rotate. |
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

Lane size: **13 code files / 240 changed lines** (4 generated artifacts; the two card warnings and their tests are most of it); planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG + spec | `gitWebhooks.test.js`, rotation integration, `openapiGitWebhookContract.test.js` | current/previous missing/corrupt → false, none → null, valid → true, keys match | unit command + `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookRotationGrace.integration.test.js --runInBand` |
| FR2 | Frontend | `webhookSettings.test.ts`, `git.test.js` | one warning per unusable secret; silent on true/null/unconfigured; camel/snake/omitted normalization | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts src/__tests__/git.test.js` |
| NFR1 | Backend + frontend | all four | no secret fields; existing contract preserved | same commands |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of corrupt/missing/valid reads, rotate, normalization, the card and the generated diff. | — | — |
| 1 | independent reviewer | B1: fg-93 D1 was claimed closed while only the current secret was surfaced. Non-blocking: real-PG coverage of the field was overstated; absent-field and unconfigured-silent boundaries were unasserted; generated/manual nullability differed. | Surfaced `previousSecretUsable` with its own warning (truthfully closing fg-93 D1); the expiry helper now takes the booleans (at most two decrypts); added real-PG assertions, omitted-field normalization, the unconfigured-silent case and documented the nullability choice. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `ecbbfe30` | Backend 201/2856; real-PG rotation 7/7; frontend 72/697; typecheck/build clean; lint 0 errors | Read/rotate expose current and previous usability; the card warns per unusable secret and stays silent for older payloads; at most two decrypts run; real-PG and boundary cases asserted. |
| 2026-12-05 | `f357f7c4` | Jenkins PR-431; backend 201/2859 at the merge; real-PG rotation 7/7; frontend 72/697; lint 0 errors | Merged as #431 (head `1d044f8f`); closes `fg-93` D1 and `fg-95` D1. Lane was 13 code files / 240 lines (4 generated artifacts), over the 8-file guideline for a cross-layer change; documented as accepted. |
