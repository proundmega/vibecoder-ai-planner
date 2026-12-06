# 03 — Implementation (fg-110)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Snapshot the runtime gauges** — expose the last success, failure streak and
   active alert reasons from `GitWebhookDeliveryMetrics` — verify: metrics test.
2. **Build the health view** — query the existing inventory and derive the
   status in `GitWebhookDeliveryRetentionService.health()` — verify: service
   tests for healthy/alerting/unknown/disabled/degraded.
3. **Expose it read-only** — add the super-admin route — verify: route tests for
   401/403/200 and the response envelope.
4. **Link the deferred item** — point `fg-76` D2 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitWebhookDeliveryMetrics.js` | MODIFY | `snapshot()` for the timestamp, streak, alert and inventory gauges. |
| `backend/src/services/GitWebhookDeliveryRetentionService.js` | MODIFY | `health()` reusing `INVENTORY_SQL` and the config resolvers. |
| `backend/src/api/v1/index.js` | MODIFY | `GET /admin/retention/health` behind `USER_VIEW_ALL`. |
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | MODIFY | Snapshot and health status/field tests. |
| `backend/src/__tests__/apiRetentionHealth.test.js` | CREATE | 401/403/200 route tests. |
| `planning/DONE/fg-76-retention-health-alerts/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-110. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#445)`. |
| `planning/fg-110-retention-health/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend route | `apiRetentionHealth.test.js` | 401 without a token; 403 for a non-admin; 200 for super-admin | `cd backend && npx jest src/__tests__/apiRetentionHealth.test.js --runInBand` |
| FR2 | Backend unit/route | `gitWebhookDeliveryRetention.test.js`, `apiRetentionHealth.test.js` | every field, envelope and representative payload | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js src/__tests__/apiRetentionHealth.test.js --runInBand` |
| FR3 | Backend unit | `gitWebhookDeliveryRetention.test.js` | healthy, alerting, unknown, disabled, degraded | same |
| NFR1 | Backend unit | `gitWebhookDeliveryRetention.test.js` | existing purge/loop tests pass; the health query is read-only | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand` |

Name tests with the requirement ID (`FG-109 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the permission gate, every status branch and the degraded path. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `78849028` | Backend 202 suites / 2881 tests; targeted 47/47; lint 0 errors | Adds the metrics snapshot, service health view and super-admin route; covers healthy/alerting/unknown/disabled/degraded plus 401/403/200. |
