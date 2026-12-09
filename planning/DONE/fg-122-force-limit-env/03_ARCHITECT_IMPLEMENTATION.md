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
| FR1 | Backend unit | `mergeForceRateLimitConfig.test.js` | defaults, in-range overrides, accepted bounds, and fallbacks for `1001`, `3601`, `2abc`, `1.5` and exponent forms | `cd backend && npx jest src/__tests__/mergeForceRateLimitConfig.test.js --runInBand` |
| FR1 | Backend env | `envValidation.test.js` | both keys at min/max and outside the range | `cd backend && npx jest src/__tests__/envValidation.test.js --runInBand` |
| FR2 | Backend route | `gitRoutes.test.js` | limit 2 -> 200/200/429 and two service calls | `cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand` |
| NFR1 | Existing + generated | `backend && npm test`, `scripts/check-generated-api.sh` | other paths unchanged; spec/client current | `cd backend && npm test && cd .. && bash scripts/check-generated-api.sh` |

Name tests with the requirement ID (`FG-122 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the defaults, startup bounds and the per-request resolver. | — | — |
| 1 | reviewer | The helper only checked `> 0`, so direct input could exceed 1..1000 / 1..3600 or accept `2abc`/`1.5`; the Results lacked the final head/merge commit and the Review record lacked this round. | The helper now requires strict digits and re-applies both bounds; tests cover `1001`, `3601`, `2abc`, `1.5`, exponent forms and a mixed valid/invalid pair. Added the final-head/Jenkins #2, merge commit and this round. | approved; final head `92c9ccfd` (Jenkins #3); merged `c5b5eb94` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-07 | `64919744` | Backend 207 suites / 2964 tests; targeted 126/126; generated API current; lint 0 errors | Adds the env-configurable force limit/window with startup bounds, Compose/.env plumbing, per-request resolution and the regenerated description. |
| 2026-12-07 | `b58a61a3` (Jenkins #2) | Backend 207 suites / 2964 tests; targeted 126/126; generated API current; lint 0 errors | Docs head with the suite and first results; Jenkins PR-473 #2 SUCCESS. |
| 2026-12-07 | `ed0f5022` | Backend merge of master `5fef9c05` (fg-48 checker) | Merge commit before review round 1; no conflicts, planning check passed. |
| 2026-12-07 | `cba3cb41` | Backend 207 suites / 2965 tests; targeted 127/127; generated API current; lint 0 errors | Review round 1: strict digits plus both bounds in the helper, with out-of-range/decimal/exponent tests. |
| 2026-12-08 | `92c9ccfd` (final reviewed head; Jenkins #3) | Backend 207 suites / 2965 tests; targeted 127/127; generated API current; lint 0 errors | Final reviewed head; Jenkins PR-473 #3 SUCCESS. |
| 2026-12-08 | merged `c5b5eb94` | Backend 207 suites / 2965 tests; targeted 127/127; generated API current; lint 0 errors | Merged as #473; closes the fg-121 D1 follow-up. fg-122 D1 (settings UI) and D2 (hot reload) remain deferred. |
