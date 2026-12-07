# 03 — Implementation (fg-121)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Key the limiter by identity** — add an optional `keyGenerator` to the
   shared limiter while keeping the IP default — verify: middleware test.
2. **Limit the force route** — insert the limiter after `verifyToken` with a
   user-scoped key — verify: route test.
3. **Link the deferred items** — point fg-118 D2 / fg-120 D2 here and index the
   suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/middleware/auth.js` | MODIFY | Optional `keyGenerator`; the default bucket stays the client IP. |
| `backend/src/api/git.js` | MODIFY | Add `rateLimiter(10, 60000, user key)` to the force route. |
| `backend/src/__tests__/rateLimiter.test.js` | MODIFY | Same-IP, two-user isolation test. |
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | 11 force calls: 10 pass, the 11th is 429. |
| `planning/DONE/fg-118-merge-force-now/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-121. |
| `planning/DONE/fg-120-force-now-audit/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-121. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-121-force-rate-limit/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend route | `gitRoutes.test.js` | 10 owner forces pass, the 11th is 429 and the service is not called again | `cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand` |
| FR2 | Backend unit | `rateLimiter.test.js` | two users on one IP have separate buckets; only the over-limit user is blocked | `cd backend && npx jest src/__tests__/rateLimiter.test.js --runInBand` |
| NFR1 | Existing suites | `backend && npm test` | force/merge-queue behavior and the `INTEGRATION_TESTS=1` bypass are unchanged; no generated API diff | `cd backend && npm test` |

Name tests with the requirement ID (`FG-121 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the user key, the route order and the below-limit path. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-07 | `45dfd2fe` | Backend 206 suites / 2956 tests; targeted 105/105; lint 0 errors | Uses the controller's `userId ?? id` fallback for the limiter bucket so older tokens remain per-user. |
| 2026-12-07 | `c296a30a` | Backend 206 suites / 2956 tests; targeted 105/105; generated API current; lint 0 errors | Per-user 10/minute limiter on the force route via an optional key generator; the IP default is unchanged. |
