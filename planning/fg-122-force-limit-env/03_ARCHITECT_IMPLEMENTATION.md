# 03 — Implementation (fg-122)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Add the config helper** — read both env keys with defaults/fallbacks —
   verify: config test.
2. **Bound the keys** — add both to `envValidation` so startup rejects bad
   values — verify: env-validation bounds test.
3. **Resolve per request** — wrap the force limiter so the limit/window are
   read per call — verify: route test with a lower limit.
4. **Publish the knobs** — `.env.example`, Compose and the OpenAPI description;
   regenerate the spec/client.
5. **Link the deferred item** — point fg-121 D1 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/config/mergeForceRateLimit.js` | CREATE | Defaults, env parsing and defensive fallbacks. |
| `backend/src/utils/envValidation.js` | MODIFY | Bounded `MERGE_FORCE_RATE_LIMIT` / `MERGE_FORCE_RATE_WINDOW_SECONDS`. |
| `backend/src/api/git.js` | MODIFY | Per-request force limiter resolver. |
| `backend/src/__tests__/mergeForceRateLimitConfig.test.js` | CREATE | Defaults, overrides and fallbacks. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Explicit bounds cases for both keys. |
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | Configured lower limit blocks earlier. |
| `backend/src/api/openapi-generated.json` | MODIFY | Refreshed force-route description. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY | Refreshed generated docs. |
| `.env.example`, `docker-compose.yml` | MODIFY | Pass the two keys with their defaults. |
| `planning/DONE/fg-121-force-rate-limit/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-122. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-122-force-limit-env/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `mergeForceRateLimitConfig.test.js` | defaults, overrides and invalid fallbacks | `cd backend && npx jest src/__tests__/mergeForceRateLimitConfig.test.js --runInBand` |
| FR1 | Backend env | `envValidation.test.js` | both keys at min/max and outside the range | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Backend route | `gitRoutes.test.js` | limit 2 -> 200/200/429 and two service calls | `cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand` |
| NFR1 | Existing + generated | `backend && npm test`, `scripts/check-generated-api.sh` | other paths unchanged; spec/client current | `cd backend && npm test && cd .. && bash scripts/check-generated-api.sh` |

Name tests with the requirement ID (`FG-122 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the defaults, startup bounds and the per-request resolver. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-07 | `64919744` | Backend 207 suites / 2964 tests; targeted 126/126; generated API current; lint 0 errors | Adds the env-configurable force limit/window with startup bounds, Compose/.env plumbing, per-request resolution and the regenerated description. |
