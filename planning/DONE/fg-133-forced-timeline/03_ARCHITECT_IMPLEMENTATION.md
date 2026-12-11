# 03 — Implementation (fg-133)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Type-filtered read** — `getHarnessProjectEvents(projectId, { type:
   'merge_queue.forced', limit: '10' })` on mount and Refresh, best-effort —
   verify: render and silent-failure tests.
2. **View model** — defensive payload access into a computed row list; hide the
   section when empty — verify: partial-payload and empty tests.
3. **Force refresh** — reload the timeline after a successful force — verify:
   force test asserts a second read.
4. **Index the suite** — `PENDING.txt`, `HARNESS_ROADMAP.md` and fg-125 D3.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | Timeline read, row view model, section markup and styles. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Render, silent failure, empty and force-refresh cases. |
| `planning/DONE/fg-125-merge-queue-ui/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-133. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-133-forced-timeline/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | two events render time, ticket, PR, provider, sha, actor, attempts; the wrapper is type-filtered and limited | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR2 | Frontend unit | `mergeQueuePanel.test.ts` | a rejected read is silent and the queue still renders; an empty list hides the section | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR3 | Frontend unit | `mergeQueuePanel.test.ts` | a successful force reloads the timeline | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the best-effort read and the defensive payload access. | — | — |
| 1 | reviewer | None blocking. Non-blocking: FR3 also promises a Refresh reload, but the existing refresh test does not assert the timeline read; the force reload is covered and the implementation includes `loadForced` in `refresh()`. | Verified the payload fields and `event_timestamp DESC` ordering against `MergeQueueService._emitForced` and `HarnessEventService.listForProject`; tracked the missing Refresh assertion as D4. | approved; final head `d567d58c` (Jenkins #3); merged `17a6c53f` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `441f2514` | Frontend 735/74; targeted 29; backend 3049; typecheck; lint 0 errors | Adds the forced-event timeline (best-effort read, defensive payload); closes fg-125 D3. |
| 2026-12-10 | `df4cc379` (Jenkins #1, #2) | Frontend 735/74; targeted 29; backend 3049; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-509 #1 and #2 SUCCESS. |
| 2026-12-10 | `d567d58c` (final docs head; Jenkins #3) | Frontend 735/74; targeted 29; backend 3049; typecheck; lint 0 errors | Final docs head; Jenkins PR-509 #3 SUCCESS. |
| 2026-12-10 | merged `17a6c53f` | Frontend 735/74; targeted 29; backend 3049; typecheck; lint 0 errors | Merged as #509; closes fg-125 D3; D4 done in fg-134 (#512, `bd31037d`). fg-133 D1-D3 remain deferred. |
