# 03 — Implementation (fg-126)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Read route** — add `GET /:projectId/merge-queue-policy` with the queue
   read authorization and `mergeForceRateLimitConfig()` — verify: route tests.
2. **Panel line** — fetch the policy alongside the list and show the effective
   limit; a policy failure is ignored — verify: component tests.
3. **Type fix** — widen `MergeQueueForceResult.stale` to the array the backend
   returns (fg-125 D6).
4. **Spec + indexes** — regenerate `openapi-generated.json`, index the suite,
   point fg-122 D1 and fg-125 D6 at it.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/controllers/gitController.js` | MODIFY | `getMergeQueuePolicy` action. |
| `backend/src/api/git.js` | MODIFY | Additive policy route + JSDoc. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated spec. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY | Regenerated client (CI Generated API gate). |
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | Defaults, env override and non-owner 403. |
| `frontend/src/api/mergeQueue.ts` | MODIFY | Policy type/wrapper; `stale` array type. |
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | Header limit line + policy refresh. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Line shown, policy failure tolerated, refresh both. |
| `frontend/src/__tests__/mergeQueueApi.test.ts` | MODIFY | Policy URL. |
| `frontend/src/__tests__/projectDetailRouting.test.ts` | MODIFY | Mock the policy read. |
| `planning/DONE/fg-122-force-limit-env/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-126. |
| `planning/DONE/fg-125-merge-queue-ui/00_ARCHITECT_CHECKLIST.md` | MODIFY | D6 points at fg-126. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-126-force-limit-policy/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend route | `gitRoutes.test.js` | defaults, env override, non-owner 403 | `cd backend && npm test -- --runTestsByPath src/__tests__/gitRoutes.test.js` |
| FR2 | Frontend unit | `mergeQueuePanel.test.ts` | limit line, policy failure tolerated, refresh updates both | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Backend + Frontend | full suites, typecheck, lint | additive route, regenerated spec, no schema diff | `cd backend && npm test && npm run lint`; `cd frontend && npm run typecheck && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the route authorization, the informational failure path and the spec regen. | — | — |
| 1 | reviewer | The branch/evidence were behind master `eab90226`, the `00` change impact named `fetchMergeQueuePolicy` instead of `fetchMergeForceLimit`, and the default 10/60 route test did not clear `MERGE_FORCE_RATE_LIMIT`/`MERGE_FORCE_RATE_WINDOW_SECONDS`. | Merged master `eab90226` (`ef07d33e`), corrected the wrapper name, cleared/restored both env vars in the default test, and reran the full pipeline and Jenkins on the merged tree. | approved; final head `92cb5f52` (Jenkins #9); merged `b8d6d059` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `00aafa83` | Backend 2987; frontend 720/74; targeted 25; typecheck; lint 0 errors | Adds the policy route, the panel limit line, the tolerated policy failure and the `stale` array type; closes fg-122 D1 and fg-125 D6. |
| 2026-12-10 | `b821930d` (Jenkins #3) | Backend 2987; frontend 720/74; targeted 25; typecheck; lint 0 errors | Regenerates the frontend API client for the policy route (CI Generated API gate); Jenkins PR-488 #3 SUCCESS. |
| 2026-12-10 | `ef07d33e` (merge master) | Backend 2987; frontend 720/74; planning 9 suites / 8 templates | Merges master `eab90226` (fg-50 closeout) before the review fixes; no conflict, new checker passes. |
| 2026-12-10 | `bc938469` | Backend 2987; targeted 87; frontend 720/74; typecheck; lint 0 errors | Review round 1: isolates the default force-limit test from caller env and corrects the wrapper name in `00`. |
| 2026-12-10 | `a09ace9e` (Jenkins #6) | Backend 2987; frontend 720/74; planning 9 suites / 8 templates; lint 0 errors | Final reviewed head on the merged tree; Jenkins PR-488 #6 SUCCESS. |
| 2026-12-10 | `92cb5f52` (final docs head; Jenkins #9) | Backend 2987; frontend 720/74; planning 9 suites / 8 templates; lint 0 errors | Final docs head; Jenkins PR-488 #9 SUCCESS. |
| 2026-12-10 | merged `b8d6d059` | Backend 2987; frontend 720/74; planning 9 suites / 8 templates; lint 0 errors | Merged as #488; closes fg-122 D1 and fg-125 D6. fg-126 D1-D3 remain deferred. |
