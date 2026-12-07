# 03 — Implementation (fg-118)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Open the window** — clear `next_attempt_at` for the target queued row and
   reject unknown/non-queued rows — verify: service tests.
2. **Process the target** — let `claimNext`/`processNext` accept an optional
   `queueId` and filter the claim — verify: targeted-claim test.
3. **Expose it** — human-only controller, route and OpenAPI annotation — verify:
   route tests and the generated-artifact check.
4. **Link the deferred item** — point `fg-82` D3 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | `forceNow`, optional `queueId` on claim/process. |
| `backend/src/controllers/gitController.js` | MODIFY | `forceMergeQueueEntry` with project-owner access. |
| `backend/src/api/git.js` | MODIFY | `POST /:projectId/merge-queue/:queueId/force` and its OpenAPI annotation. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated from the new route JSDoc. |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY | Generated client method for the force route. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | Target claim, clear+process, unknown/non-queued cases. |
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | Owner 200 and non-owner 403. |
| `planning/DONE/fg-82-merge-queue-retry/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-118. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#461)`, then `Merged (#461, 74f601a9)`. |
| `planning/DONE/fg-118-merge-force-now/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/route | `mergeQueueService.test.js`, `gitRoutes.test.js` | clear+process, unknown, non-queued, owner/non-owner | `cd backend && npx jest src/__tests__/mergeQueueService.test.js src/__tests__/gitRoutes.test.js --runInBand` |
| FR2 | Backend unit | `mergeQueueService.test.js` | targeted `AND id = $2::uuid` claim | same |
| NFR1 | Backend unit | existing merge-queue suite | existing claim/process/worker paths unchanged | `cd backend && npm test` |
| NFR1 | Generated artifacts | `openapi-generated.json`, `GitService.ts` | the force route and its errors are in the spec/client | `bash scripts/check-generated-api.sh` |

Name tests with the requirement ID (`FG-118 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the target claim, the non-queued rejection and the project-owner gate. | — | — |
| 1 | independent reviewer | Blocking: the new route had no OpenAPI annotation, so it was absent from `/api/docs` and the generated client. Non-blocking: a forced retry consumes a normal attempt via `claimNext` (worth knowing near the cap); the new FR1/FR2 test labels were swapped; D1–D3 remain deferred. | Added the route annotation, regenerated the spec/client, aligned the test IDs, documented the attempt consumption in A4/Change impact, and asserted the clear SQL does not touch `attempts`. | approved; merged as #461 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `0c92fd61` | Backend 203 suites / 2920 tests; targeted 142/142; lint 0 errors | Adds the human-only force route, clears only the target backoff and processes that entry through the normal merge gate; unknown/non-queued and non-owner paths are covered. |
| 2026-12-06 | `74f601a9` | Merged master 203 suites / 2920 tests (closeout head: 203/2920; targeted 142/142; generated API current; frontend typecheck; lint 0 errors) | Merged as #461; closes fg-82 D3. Documents that a force consumes a normal attempt via `claimNext`; D1–D3 remain deferred. |
