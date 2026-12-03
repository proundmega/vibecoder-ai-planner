# 03 — Implementation (fg-74)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Resolve the three values** — interval seconds → ms, batch size and batch
   cap, each with the `fg-66` default and bound — verify: unit tests.
2. **Use them in the sweep** — `purgeExpired` defaults to the env batch/cap and
   `start` defaults to the env interval; explicit arguments still win —
   verify: retention unit tests.
3. **Wire the deployment** — `docker-compose.yml` forwards the three vars to
   the API with the same defaults — verify: compose wiring test.
4. **Document** — `.env.example` and the README env table list the vars —
   verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitWebhookDeliveryRetentionService.js` | MODIFY | `resolveRetentionIntervalMs`/`resolveBatchSize`/`resolveMaxBatches`; env defaults in `purgeExpired`/`start`; export the resolvers. |
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | MODIFY | Env defaults/clamps, sweep parameters, interval scheduling and explicit-`intervalMs` precedence. |
| `backend/src/__tests__/gitWebhookComposeWiring.test.js` | MODIFY | Forwarding, interpolation and defaults for the three vars. |
| `docker-compose.yml` | MODIFY | Forward the three vars to the API service. |
| `.env.example`, `README.md` | MODIFY | Document the three vars and bounds. |
| `planning/DONE/fg-65-webhook-delivery-api/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 records the live tail as done (#362). |
| `planning/fg-74-retention-tuning/*` | CREATE | This suite. |

Lane size: **6 code/config files / 199 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | env batch/cap reach the `DELETE` params; interval env schedules the tick; defaults and clamps hold; whitespace values fall back | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js` |
| FR1 | Deploy/compose | `gitWebhookComposeWiring.test.js` | the API service forwards and interpolates all three vars; unset renders the defaults | `cd backend && npx jest src/__tests__/gitWebhookComposeWiring.test.js` |
| FR2 | Docs | `.env.example`, `README.md` | three keys with defaults/bounds are present | manual review |
| NFR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | invalid/whitespace values fall back; explicit `batchSize`/`maxBatches`/`intervalMs` win, including a full-batch `maxBatches` case; existing tests unchanged | same |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None. Self-check: defaults pinned, clamps, explicit-arg precedence. | — | — |
| 1 | independent reviewer | `fg-74/00` checked “Plan merged” while #366 was open; whitespace-only env values clamped instead of falling back; the explicit `maxBatches` test stopped after one partial batch. | Unchecked “Plan merged”; trim env values and add the whitespace fallback test; add a full-batch explicit-cap test; update the stale evidence hashes and the index comment. | passed at `7b6a874d`; merged `929b5f55` (#366) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `24e973c1` | Backend 198 suites / 2738 tests (retention 19); lint 0 errors | Env interval/batch/cap resolvers with defaults and clamps, env values reach the `DELETE` parameters, explicit arguments win, and `start()` schedules from the env interval. |
| 2026-12-03 | `1863927f` | Backend 198 suites / 2740 tests (retention 20, compose wiring 5); lint 0 errors | Deployment follow-up: Compose forwards the three vars with the defaults, the wiring test asserts forwarding/interpolation/defaults, explicit `intervalMs` precedence is covered, and the README env table documents the vars. `fg-65` D2 now records the live tail as done. |
| 2026-12-03 | `7b6a874d` | Retention 22/22; compose 7/7; lint clean | Trimmed whitespace fallback, full-batch explicit maxBatches, plan-merged checkbox corrected; merged master (fg-72) with both env sets. |
| 2026-12-03 | `929b5f55` | Jenkins PR-366 #4 SUCCESS; retention 22/22; compose 7/7; lint 0 | Merged as #366; closes fg-66 D4. |
