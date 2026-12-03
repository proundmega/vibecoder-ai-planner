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
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | MODIFY | FR1–FR3/NFR1–NFR2 tests (33 total). |
| `backend/src/__tests__/gitWebhookComposeWiring.test.js` | MODIFY | Threshold forwarding/interpolation/default. |
| `docker-compose.yml`, `.env.example`, `README.md` | MODIFY | Forward (default `3`) and document the var. |
| `planning/check-planning.js`, `planning/README.md` | MODIFY | Reject duplicate ids; document the rule and the DONE/archived scan. |
| `backend/src/__tests__/planningTemplates.test.js` | MODIFY | Active-vs-active and active-vs-DONE duplicate fixtures. |
| `planning/fg-76-retention-health-alerts/*` | CREATE | This suite. |
Lane: **10 code/config files / 423 changed lines**; planning docs exempt.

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
| 1 | independent reviewer | duplicate fg-75 id; FR3 re-alert untested; Plan merged checked while #371 is open; conflicts with #370; sync-throw path untested; risk underclassified | Renumbered to fg-76; added post-recovery re-alert, never-succeeded and sync-throw tests; plan row unchecked; risk medium; duplicate-id gate + fixtures; rebased on #370 (`d51f98ce`) | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `2750146b` | Backend 199 suites / 2779 tests (retention 28, wiring 7); lint 0 errors | Initial slice: failure/staleness alerts, recovery, gauges, threshold wiring (pre-#370 merge). |
| 2026-12-03 | `0f5e3207` | Backend 199 suites / 2787 tests (retention 33, wiring 7, planning fixtures 16); lint 0 errors | Review fixes + rebase on #370: fg-76 renumber, later-streak re-alert, never-succeeded, sync-throw, duplicate-id gate with fixtures, cadence log coexists. |
| 2026-12-03 | `64d64996` | Backend 199 suites / 2787 tests (retention 33, wiring 7, planning fixtures 16); lint 0 errors; planning checks pass | Merged as #371 (reviewed head `4417e480`); closes `fg-66` D3. |
