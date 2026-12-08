# 03 — Implementation (fg-121)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Key the limiter by identity** — add optional `keyGenerator`,
   `skipIpWhitelist` and `standardErrorEnvelope` behavior to the shared
   limiter while keeping the auth-route defaults — verify: middleware test.
2. **Limit the force route** — insert the limiter after `verifyToken` with a
   user-scoped key, the whitelist opt-out and the standard 429 body — verify:
   route test.
3. **Refresh the contract** — document the 429 and regenerate the spec/client.
4. **Link the deferred items** — point fg-118 D2 / fg-120 D2 here and index the
   suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/middleware/auth.js` | MODIFY | Optional `keyGenerator`, `skipIpWhitelist` and `standardErrorEnvelope`; the defaults keep the IP bucket, whitelist bypass and legacy body. |
| `backend/src/api/git.js` | MODIFY | Force route uses the user key, skips the whitelist and returns the standard envelope; documents the 429. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated 429 description for the force route. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY | Regenerated 429 documentation. |
| `backend/src/__tests__/rateLimiter.test.js` | MODIFY | User isolation, standard body, whitelist bypass and `skipIpWhitelist` cases. |
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | 11 force calls: 10 pass, the 11th is 429 with the standard body. |
| `planning/DONE/fg-118-merge-force-now/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-121. |
| `planning/DONE/fg-120-force-now-audit/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-121. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-121-force-rate-limit/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend route | `gitRoutes.test.js` | 10 owner forces pass, the 11th is 429 with the standard `RATE_LIMITED` body and the service is not called again | `cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand` |
| FR2 | Backend unit | `rateLimiter.test.js` | two users on one IP have separate buckets; only the over-limit user is blocked | `cd backend && npx jest src/__tests__/rateLimiter.test.js --runInBand` |
| FR3 | Backend unit | `rateLimiter.test.js` | a whitelisted IP bypasses the default limiter but is limited with `skipIpWhitelist` | same |
| NFR1 | Existing suites + generated | `backend && npm test`, `scripts/check-generated-api.sh` | force/merge-queue behavior and the `INTEGRATION_TESTS=1` bypass are unchanged; the 429 is in the spec/client and the artifacts are current | `cd backend && npm test && cd .. && bash scripts/check-generated-api.sh` |

Name tests with the requirement ID (`FG-121 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the user key, the route order and the below-limit path. | — | — |
| 1 | reviewer | NFR1 claimed no API-contract change while the PR added a 429 and regenerated artifacts; the 429 used the auth limiter's non-standard body; the per-file table/Results omitted the generated files and the round-1/final heads; the IP whitelist bypassed the per-user limit. | Rewrote NFR1 and added FR3; the force route now uses `standardErrorEnvelope` and `skipIpWhitelist`; added the generated files to the per-file table and matrix; recorded the missing heads and this round; regenerated the spec/client. | approved; final head `7cab8862` (Jenkins #4); merged `3a79b5f9` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-07 | `c296a30a` | Backend 206 suites / 2956 tests; targeted 105/105; generated API current; lint 0 errors | Per-user 10/minute limiter on the force route via an optional key generator; the IP default is unchanged. |
| 2026-12-07 | `6bb15ab5` (Jenkins #2) | Backend 206 suites / 2956 tests; targeted 105/105; generated API current; lint 0 errors | Docs head with the suite and first results; Jenkins PR-470 #2 SUCCESS. |
| 2026-12-07 | `45dfd2fe` | Backend 206 suites / 2956 tests; targeted 105/105; lint 0 errors | Uses the controller's `userId ?? id` fallback for the limiter bucket so older tokens remain per-user. |
| 2026-12-07 | `79f76783` (Jenkins #3) | Backend 206 suites / 2956 tests; targeted 105/105; generated API current; lint 0 errors | Docs head after the user-id fallback; Jenkins PR-470 #3 SUCCESS. |
| 2026-12-07 | `5a4dd418` | Backend 206 suites / 2959 tests; targeted 108/108; generated API current; lint 0 errors | Review round 1: standard 429 envelope, whitelist opt-out, generated-file accounting; middleware and route tests extended. |
| 2026-12-07 | `7cab8862` (final reviewed head; Jenkins #4) | Backend 206 suites / 2960 tests; targeted 108/108; generated API current; lint 0 errors | Final reviewed head after merging master `a75507bb` (one added master test); Jenkins PR-470 #4 SUCCESS. |
| 2026-12-07 | merged `3a79b5f9` | Backend 206 suites / 2960 tests; targeted 108/108; generated API current; lint 0 errors | Merged as #470; closes the fg-118 D2 / fg-120 D2 follow-up. fg-121 D1 (env config) and D2 (per-entry cooldown) remain deferred. |
