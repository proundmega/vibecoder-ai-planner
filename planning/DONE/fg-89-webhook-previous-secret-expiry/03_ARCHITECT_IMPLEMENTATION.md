# 03 — Implementation (fg-89)

## Plan

1. **Read the expiry** — select `webhook_previous_secret_expires_at` and return it
   only when it is still in the future.
2. **Rotate response** — include the retained previous expiry in `RETURNING` and
   the response.
3. **Card label** — normalize the new field and render an absolute UTC date row.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Read/rotate responses expose `previousSecretExpiresAt` when active. |
| `backend/src/api/git.js`, `backend/src/api/openapi-generated.json` | MODIFY | Document the additive read/rotate response field; regenerate the spec. |
| `frontend/src/api/git.ts` | MODIFY | `GitWebhookInfo.previousSecretExpiresAt` normalization. |
| `frontend/src/components/WebhookSettingsCard.vue` | MODIFY | “Previous secret expires” row. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | FR1/FR2/NFR1 unit coverage. |
| `backend/src/__tests__/integration/gitWebhookRotationGrace.integration.test.js` | MODIFY | Real-PG read/rotate expiry assertions. |
| `frontend/src/__tests__/webhookSettings.test.ts` | MODIFY | FR3 card coverage. |
| `frontend/src/__tests__/git.test.js` | MODIFY | Snake_case expiry normalization. |
| `planning/fg-89-webhook-previous-secret-expiry/*` | CREATE | Full suite: `00`–`03`. |

Lane size: **9 code files / 150 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + real PG | `gitWebhooks.test.js`, rotation integration | future/past/missing expiry; real read after rotation | unit and integration commands |
| FR2 | Backend unit | `gitWebhooks.test.js` | rotate with grace and with grace 0 | same unit command |
| FR3 | Frontend | `webhookSettings.test.ts`, `git.test.js` | expiry row present; snake_case field normalized | `cd frontend && npx vitest run src/__tests__/webhookSettings.test.ts src/__tests__/git.test.js` |
| NFR1 | Backend + frontend | all three | no previous secret; existing fields unchanged | same commands |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of future/past expiry, grace 0, secret non-disclosure and card presence. | — | — |
| 1 | independent reviewer | B1: the read advertised a future expiry even after grace `0` revoked the previous secret. B2: a cross-layer/API change used the light template. | B1: the helper now requires grace `> 0`, with unit and real-PG kill-switch assertions. B2: converted to the full `00`–`03` suite, with `01` requirements/change impact and `02` design/failure/security. Also added absent-row/camelCase tests, regenerated the spec and tightened real-PG equality. | passed at `74e30304`; status row corrected after review |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

The pre-#399 rows above record the branch heads; the merged row reports the
squash commit. `21a031fe` is 2829 backend tests because the squash includes
#395's two tests (corrected 2026-12-04; the original 2827 came from the
pre-#395 branch head).

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `8e83855d` | Backend 199 suites / 2827 tests (gitWebhooks 35); frontend 72 files / 691 tests; real-PG rotation 5/5; lint 0 errors | Read/rotate expose only an active previous-secret expiry; expired/missing values are null; the card shows the UTC expiry; secret non-disclosure and snake_case normalization covered. |
| 2026-12-03 | `0d63b1c0` | Backend 199 suites / 2827 tests; frontend 72 files / 692 tests; real-PG rotation 5/5; lint 0 errors | Review fix: grace `0` hides the expiry; suite converted to full `00`–`03`; absent-row/camelCase tests, regenerated spec, JSDoc and real-PG equality assertions. |
| 2026-12-03 | `21a031fe` | Jenkins PR-399; backend 199/2829; frontend 72/692; real-PG rotation 5/5; lint 0 errors | Merged as #399 (head `1b6761c3`); closes `fg-72` D3. D1 (countdown) and D2 (typed OpenAPI schema) remain deferred. |
