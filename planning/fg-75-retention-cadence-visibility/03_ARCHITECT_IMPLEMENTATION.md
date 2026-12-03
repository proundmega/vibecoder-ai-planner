# 03 — Implementation (fg-75)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Validate the cadence env** — add the three fg-74 variables to
   `optionalEnvVars` with the 21600 / 1000 / 20 defaults — verify:
   `envValidation` unit tests.
2. **Log the effective cadence** — `start()` resolves the interval, batch,
   cap and days, then logs one line with the values actually used — verify:
   retention unit test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | Validate the three retention tuning vars with their defaults. |
| `backend/src/services/GitWebhookDeliveryRetentionService.js` | MODIFY | Log the effective cadence once in `start()`. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Defaults and invalid values for the three keys. |
| `backend/src/__tests__/gitWebhookDeliveryRetention.test.js` | MODIFY | Effective/clamped cadence log; existing `log` fakes gain `info`. |
| `.env.example` | MODIFY | Comment states that malformed/negative values fail startup and out-of-range values clamp. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#370)`. |
| `planning/DONE/fg-74-retention-tuning/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-75 as `in review`. |
| `planning/fg-75-retention-cadence-visibility/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js` | defaults, accepted value and rejected negative/non-numeric per key | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Backend unit | `gitWebhookDeliveryRetention.test.js` | one log line with the clamped effective cadence | `cd backend && npx jest src/__tests__/gitWebhookDeliveryRetention.test.js --runInBand` |
| NFR1 | Backend unit | both files | explicit arguments and resolver fallbacks unchanged | same |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js`, `node planning/check-templates.js` plus the
matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of defaults, clamp values and log-once behavior. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `c12c7704` | Backend 199 suites / 2776 tests; retention 24/24; env validation 23/23; lint 0 errors | Startup validation of the three tuning vars with their defaults; `start()` logs the effective interval, batch, cap and retention days once, including clamped values; explicit arguments and resolver fallbacks unchanged. |
