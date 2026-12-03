# 03 — Implementation (fg-78)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Clear expired previous secrets** — add
   `cleanupExpiredWebhookSecrets({ now })` to `GitProjectService`, bound to the
   existing `webhook_previous_secret_expires_at` column — verify: unit +
   real-DB tests.
2. **Schedule it** — export `startWebhookSecretCleanup()` (immediate tick, daily
   timer, `.unref()`, stop function) and call it from `index.js`, adding the stop
   to `gracefulShutdown` — verify: fake-timer unit test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Cleanup method and the exported starter. |
| `backend/src/index.js` | MODIFY | Start the cleanup loop and stop it on shutdown. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | Cleanup SQL/count, invalid clock, schedule/log/stop and failure paths. |
| `backend/src/__tests__/integration/gitWebhookRotationGrace.integration.test.js` | MODIFY | Expired row cleared, live row and current secret untouched. |
| `planning/fg-78-webhook-secret-cleanup/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit + integration | `gitWebhooks.test.js`, `integration/gitWebhookRotationGrace.integration.test.js` | expired-only SQL/count; expired cleared, live kept, current secret verified | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand`; `npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookRotationGrace.integration.test.js --runInBand` |
| FR2 | Backend unit | `gitWebhooks.test.js` | immediate tick, daily timer, log only non-zero, stop clears the timer | same unit command |
| NFR1 | Backend unit + integration | both files | failure logged without stopping; current secret survives cleanup | same commands |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of expired-only filter, clock and shutdown wiring. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `674e79f9` | Backend 199 suites / 2782 tests; `gitWebhooks` 33/33; rotation integration 5/5; lint 0 errors | Expired-only cleanup bound to the fg-72 columns; exported starter runs at startup and daily with `.unref()` and a stop function; live grace and current secret untouched. |
| 2026-12-03 | `1dd4bc1d` | Jenkins PR-375/2 SUCCESS; backend 199/2782; `gitWebhooks` 33/33; rotation integration 5/5 | Merged as #375; closes fg-72 D4. |
