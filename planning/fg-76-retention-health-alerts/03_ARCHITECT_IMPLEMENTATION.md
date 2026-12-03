# 03 — Implementation (fg-76)

## Plan

1. **Track health** — streak, last success, one alert per reason at the threshold or two intervals.
2. **Publish gauges** — `recordHealth` zeroes/sets the streak and `alert{reason}` labels.
3. **Wire the threshold** — env resolver, Compose forwarding, docs.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitWebhookDeliveryRetentionService.js` | MODIFY | Streak/staleness alerts, recovery log, threshold resolver. |
| `backend/src/services/GitWebhookDeliveryMetrics.js` | MODIFY | `consecutive_failures`, `alert{reason}`, `recordHealth`. |
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | MODIFY | FR1–FR3/NFR1–NFR2 tests (30 total). |
| `backend/src/__tests__/gitWebhookComposeWiring.test.js` | MODIFY | Threshold forwarding/interpolation/default. |
| `docker-compose.yml`, `.env.example`, `README.md` | MODIFY | Forward (default `3`) and document the var. |
| `planning/check-planning.js` | MODIFY | Reject duplicate suite ids across active and DONE/archived suites. |
| `planning/fg-76-retention-health-alerts/*` | CREATE | This suite. |
Lane: **8 code/config files / 379 changed lines**; planning docs exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | alert once at threshold, no repeat | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js` |
| FR2 | Backend unit | same | stale after two intervals; never-succeeded stays failures | same |
| FR3 | Backend unit | same | recovery clears gauges/logs once; a later streak re-alerts | same |
| NFR1 | Backend/compose/docs | retention + `gitWebhookComposeWiring.test.js` | default/clamp/fallback; forwarding/default; docs | both suites |
| NFR2 | Backend unit | `gitWebhookDeliveryRetention.test.js` | synchronous throw is caught; next tick runs | same |

Name tests with the requirement ID (`FR1`) so evidence maps directly. Run `node planning/check-planning.js` and `node planning/check-templates.js`, plus the matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None. Self-check: dedupe, restart reset, compose default. | — | — |
| 1 | independent reviewer | duplicate fg-75 id; FR3 re-alert untested; Plan merged checked while #371 is open; conflicts with #370; sync-throw path untested; risk underclassified | Renumbered to fg-76; added post-recovery re-alert, never-succeeded and sync-throw tests; plan row unchecked; risk medium; duplicate-id gate added; rebase ready after #370 | pending |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `ac6895e3` | Backend 199 suites / 2779 tests (retention 28, wiring 7); lint 0 errors | Failure-streak and two-interval staleness alerts with one log per reason, recovery on success, gauges for external alerting, and the threshold wired through Compose/env/docs. |
| 2026-12-03 | `e1f335e3` | Backend 199 suites / 2781 tests (retention 30, wiring 7); lint 0 errors | Review fixes: fg-76 renumber, later-streak re-alert, never-succeeded behavior, synchronous-throw path, duplicate-id planning gate; shared test fixture (379-line lane). |
