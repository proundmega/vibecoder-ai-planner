# 03 — Implementation (fg-79)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Validate at startup** — add the alert threshold to `optionalEnvVars`
   with default 3 — verify: `envValidation` unit test.
2. **Document the failure mode** — say in `.env.example` that a malformed or
   negative value fails startup — verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | Validate `GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD` (default 3). |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Default, accepted value and rejected negative/non-numeric. |
| `.env.example` | MODIFY | Comment states out-of-range values clamp and malformed/negative fails startup. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#380)`. |
| `planning/DONE/fg-76-retention-health-alerts/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-79 as `in review`. |
| `planning/fg-79-retention-alert-env/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | default 3, accepted value, rejected negative/non-numeric | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| NFR1 | Backend unit | `gitWebhookDeliveryRetention.test.js`, `gitWebhookComposeWiring.test.js` | resolver default/clamp/fallback and Compose forwarding unchanged | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js src/__tests__/gitWebhookComposeWiring.test.js --runInBand` |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of default, invalid values and unchanged resolver. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `16756454` | Backend 199 suites / 2802 tests; env validation 24/24; retention 33/33; wiring 7/7; lint 0 errors | Startup validation of the alert threshold with default 3 and rejection of malformed/negative values; the runtime resolver, clamp and Compose wiring are unchanged. |
