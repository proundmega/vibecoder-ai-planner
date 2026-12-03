# 03 — Implementation (fg-74)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Resolve the three values** — interval seconds → ms, batch size and batch
   cap, each with the `fg-66` default and bound — verify: unit tests.
2. **Use them in the sweep** — `purgeExpired` defaults to the env batch/cap and
   `start` defaults to the env interval; explicit arguments still win —
   verify: retention unit tests.
3. **Document** — `.env.example` lists the vars next to the window —
   verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitWebhookDeliveryRetentionService.js` | MODIFY | `resolveRetentionIntervalMs`/`resolveBatchSize`/`resolveMaxBatches`; env defaults in `purgeExpired`/`start`; export the resolvers. |
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | MODIFY | Env defaults/clamps, sweep parameters and interval scheduling. |
| `.env.example` | MODIFY | Document the three vars. |
| `planning/fg-74-retention-tuning/*` | CREATE | This suite. |

Lane size: **3 code/config files / 154 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | env batch/cap reach the `DELETE` params; interval env schedules the tick; defaults and clamps hold | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js` |
| FR2 | Docs | `.env.example` | three keys with defaults/bounds are present | manual review |
| NFR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | invalid values fall back; explicit args win; existing tests unchanged | same |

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

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `e849a96a` | Backend 198 suites / 2738 tests (retention 19); lint 0 errors | Env interval/batch/cap resolvers with defaults and clamps, env values reach the `DELETE` parameters, explicit arguments win, and `start()` schedules from the env interval. |
