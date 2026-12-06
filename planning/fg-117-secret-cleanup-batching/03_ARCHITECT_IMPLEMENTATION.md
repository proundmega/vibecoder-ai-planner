# 03 — Implementation (fg-117)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Bound each batch** — add `LIMIT $2` with an ordered subquery and loop until
   a partial batch or the cap — verify: batching/cap tests.
2. **Add the env keys** — resolve and clamp the batch size/cap; validate both at
   startup — verify: env tests.
3. **Document and link** — env example/README rows and the fg-78 D2 pointer.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | Bounded cleanup SQL, env resolvers and loop. |
| `backend/src/utils/envValidation.js` | MODIFY | `GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE` 1–1000; `..._MAX_BATCHES` 1–20. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | Partial batch, cap, env/clamp and SQL-shape tests. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Defaults/boundaries for both new keys. |
| `backend/src/__tests__/gitWebhookComposeWiring.test.js` | MODIFY | Forwards/interpolates/defaults the cleanup interval, batch size and cap. |
| `docker-compose.yml` | MODIFY | Forward the three secret-cleanup variables to the API service. |
| `.env.example`, `README.md` | MODIFY | Document the two new keys. |
| `planning/DONE/fg-78-webhook-secret-cleanup/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-117. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#457)`. |
| `planning/fg-117-secret-cleanup-batching/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhooks.test.js` | partial batch, cap, env/clamp and total | `cd backend && npx jest src/__tests__/gitWebhooks.test.js --runInBand` |
| FR2 | Backend unit | `gitWebhooks.test.js`, `envValidation.test.js` | SQL columns/order/limit and both env ranges | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Compose | `gitWebhookComposeWiring.test.js` | cleanup interval, batch size and cap reach the API service with defaults | `cd backend && npx jest src/__tests__/gitWebhookComposeWiring.test.js --runInBand` |
| NFR1 | Backend unit | existing fg-78/fg-105 tests | immediate pass, interval, metric, failure and timer | `cd backend && npm test` |

Name tests with the requirement ID (`FG-117 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the partial-batch stop, the cap and the env clamps. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `a88d058c` | Backend 203 suites / 2894 tests; targeted 82/82; compose 7/7; lint 0 errors | Bounded cleanup clears in ordered batches, stops on a partial batch or the cap, and returns the total; env ranges, clamping and Compose forwarding are covered. |
