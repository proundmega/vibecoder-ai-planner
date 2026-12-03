# 03 — Implementation (fg-75)

## Plan

1. **Track health** — streak, last success, one alert per reason at the threshold or two intervals.
2. **Publish gauges** — `recordHealth` zeroes/sets the streak and `alert{reason}` labels.
3. **Wire the threshold** — env resolver, Compose forwarding, docs.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitWebhookDeliveryRetentionService.js` | MODIFY | Streak/staleness alerts, recovery log, threshold resolver. |
| `backend/src/services/GitWebhookDeliveryMetrics.js` | MODIFY | `consecutive_failures`, `alert{reason}`, `recordHealth`. |
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | MODIFY | FR1–FR3/NFR1 tests (28 total). |
| `backend/src/__tests__/gitWebhookComposeWiring.test.js` | MODIFY | Threshold forwarding/interpolation/default. |
| `docker-compose.yml`, `.env.example`, `README.md` | MODIFY | Forward (default `3`) and document the var. |
| `planning/fg-75-retention-health-alerts/*` | CREATE | This suite. |
Lane: **7 code/config files / 335 changed lines**; planning docs exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | alert once at threshold, no repeat | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js` |
| FR2 | Backend unit | same | stale after two intervals | same |
| FR3 | Backend unit | same | recovery clears gauges/logs once | same |
| NFR1 | Backend/compose/docs | retention + `gitWebhookComposeWiring.test.js` | default/clamp/fallback; forwarding/default; docs | both suites |

## Verification commands

```bash
node planning/check-planning.js && node planning/check-templates.js
cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js src/__tests__/gitWebhookComposeWiring.test.js
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None. Self-check: dedupe, restart reset, compose default. | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `ac6895e3` | Backend 199 suites / 2779 tests (retention 28, wiring 7); lint 0 errors | Failure-streak and two-interval staleness alerts with one log per reason, recovery on success, gauges for external alerting, and the threshold wired through Compose/env/docs. |
