# 03 — Implementation (fg-120)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Capture the row** — make the backoff clear return the queue metadata the
   event needs — verify: service test.
2. **Emit the event** — append one best-effort `merge_queue.forced` event with
   the actor after the clear and before processing — verify: service tests.
3. **Propagate the actor** — pass the authenticated user id from the force
   controller — verify: route test.
4. **Register the type** — add it to the harness event allowlist — verify:
   known-type test.
5. **Link the deferred item** — point fg-118 D1 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | `forceNow` returns row metadata, accepts `actorId`, calls `_emitForced`. |
| `backend/src/controllers/gitController.js` | MODIFY | Pass the authenticated user id to `forceNow`. |
| `backend/src/services/HarnessEventService.js` | MODIFY | Register `merge_queue.forced` in the known-type allowlist. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | Emit payload, best-effort failure, no-emit on rejected force. |
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | Assert the actor id reaches the service. |
| `backend/src/__tests__/harnessEventService.test.js` | MODIFY | Known-type assertion includes `merge_queue.forced`. |
| `planning/DONE/fg-118-merge-force-now/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-120. |
| `planning/DONE/fg-114-post-merge-deploy-preview/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 (smoke command) is closed by fg-115. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-120-force-now-audit/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `mergeQueueService.test.js` | one `merge_queue.forced` event with queue, provider, PR, head, attempts and actor | `cd backend && npx jest src/__tests__/mergeQueueService.test.js --runInBand` |
| FR1 | Backend route | `gitRoutes.test.js` | owner force passes `actorId` from the token | same file |
| FR2 | Backend unit | `mergeQueueService.test.js` | a rejecting event store leaves the result unchanged; unknown/non-queued force emits nothing | same file |
| NFR1 | Backend unit | `harnessEventService.test.js` | `merge_queue.forced` is a known type | `cd backend && npx jest src/__tests__/harnessEventService.test.js --runInBand` |
| NFR1 | Existing suite | `backend && npm test` | retry/claim/merge/verification paths unchanged; no generated API diff | `cd backend && npm test` |

Name tests with the requirement ID (`FG-120 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the best-effort emit, the actor propagation and the rejected-force paths. | — | — |
| 1 | reviewer | Blocking: `nextAttemptAt` is always null because `UPDATE ... RETURNING` returns the cleared value (the unit mock hid it); `00` still said `pr: 466`; the final `4b7284d8`/Jenkins #3 head was only in the PR body; the 12-file diff had no overage note. | Removed `nextAttemptAt` from the event, the `RETURNING` list and the test (the requirement does not need it); set `pr: 467`; recorded the `4b7284d8`/Jenkins #3 row, merged master `a6c1f9a5` and re-ran the suites; clarified that only 6 backend code/test files count against the 8-file slice, while the other 6 are planning/index docs. | approved; final head `afbf856a` (Jenkins #6); merged `604ad6d2` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-07 | `3229153d` | Backend 206 suites / 2952 tests; targeted 162/162; generated API current; lint 0 errors | Emits one best-effort `merge_queue.forced` event with the human actor for a successful force; rejected forces emit nothing and a failed append does not change the result. |
| 2026-12-07 | `3f18905f` (Jenkins #2) | Backend 206 suites / 2952 tests; targeted 162/162; generated API current; lint 0 errors | Reviewed docs head after renumbering to fg-120; Jenkins PR-467 #2 SUCCESS. |
| 2026-12-07 | `4b7284d8` (Jenkins #3) | Backend 206 suites / 2952 tests; targeted 162/162; generated API current; lint 0 errors | Final head at review round 1; Jenkins PR-467 #3 SUCCESS. |
| 2026-12-07 | `64d871c7` | Backend 206 suites / 2954 tests; targeted 162/162; generated API current; lint 0 errors | Review round 1: dropped the always-null `nextAttemptAt`, merged master `a6c1f9a5`, and re-ran the suites. |
| 2026-12-07 | `83587a95` (Jenkins #4) | Backend 206 suites / 2954 tests; targeted 162/162; generated API current; lint 0 errors | Docs head for review round 1; Jenkins PR-467 #4 SUCCESS. |
| 2026-12-07 | `afbf856a` (final reviewed head; Jenkins #6) | Backend 206 suites / 2954 tests; targeted 162/162; generated API current; lint 0 errors | Final reviewed head for review round 1; Jenkins PR-467 #6 SUCCESS. |
| 2026-12-07 | merged `604ad6d2` | Backend 206 suites / 2954 tests; targeted 162/162; generated API current; lint 0 errors | Merged as #467; closes the fg-118 D1 follow-up. fg-120 D1 (UI timeline) and D2 (rate limiting) remain deferred. |
