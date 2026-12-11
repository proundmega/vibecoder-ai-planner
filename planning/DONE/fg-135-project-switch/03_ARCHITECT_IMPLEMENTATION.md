# 03 — Implementation (fg-135)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Reset on switch** — watch `props.projectId`, clear rows/policy/filter/notices/
   cooldown/timeline and reload all three reads — verify: component test.
2. **Late-read guard** — rely on the existing sequence tokens (bumped by the new
   loads) and assert the old read cannot write — verify: component test.
3. **Force guard** — capture the project at force start and ignore a result that
   arrives after a switch — verify: deferred-force test.
4. **Live route id** — `ProjectDetail` computes `currentProjectId` from
   `route.params.id` and passes it to the panel — verify: routing test.
5. **Index the suite** — `PENDING.txt`, `HARNESS_ROADMAP.md` and fg-125 D5.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | `projectId` watcher, reset helper, force project guard. |
| `frontend/src/views/ProjectDetail.vue` | MODIFY | `currentProjectId` computed passed to the panel. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Switch reset, late read and late force cases. |
| `frontend/src/__tests__/projectDetailRouting.test.ts` | MODIFY | Hoisted merge-queue mock; `/projects/1` → `/projects/2` case. |
| `planning/DONE/fg-125-merge-queue-ui/00_ARCHITECT_CHECKLIST.md` | MODIFY | D5 points at fg-135. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-135-project-switch/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | prop change resets and reloads with the new id | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR2 | Frontend unit | `mergeQueuePanel.test.ts` | the old project's late read is ignored | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR3 | Frontend unit | `mergeQueuePanel.test.ts` | a late force result is ignored after a switch | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR4 | Frontend routing | `projectDetailRouting.test.ts` | `/projects/1` → `/projects/2` re-reads the queue for `2` | `cd frontend && npm test -- --run projectDetailRouting` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the reset ordering and the force guard. | — | — |
| 1 | reviewer | None blocking. Non-blocking: a project switch during the force's post-result reloads can still apply project A's notice/error to project B (confirmed: the #42 notice appears over project B's #99 rows). | Added D3 for a post-reload project re-check and corrected the failure-mode wording; the watcher, late-read, late-force and routing guards are otherwise correct and each fails when removed. | approved; final head `e18c0e08` (Jenkins #4); merged `817333ef` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `e1e7764f` | Frontend 747/75; targeted 34 + 7; backend 3053; typecheck; lint 0 errors | Reloads the panel on a project switch and drops late reads/force results; closes fg-125 D5. |
| 2026-12-10 | `320699a2` (Jenkins #1, #2) | Frontend 747/75; targeted 34 + 7; backend 3053; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-514 #1 and #2 SUCCESS. |
| 2026-12-10 | `e18c0e08` (final docs head; Jenkins #4) | Frontend 747/75; targeted 34 + 7; backend 3053; typecheck; lint 0 errors | Final docs head; Jenkins PR-514 #4 SUCCESS. |
| 2026-12-10 | `817333ef` (merged tree, on fg-51 `ad8a8fe0`) | Frontend 747/75; targeted 34 + 7; backend 3056/212; typecheck; lint 0 errors; planning 0 warnings | Merged as #514 on the advanced master; merged-tree rerun after the fg-51 closeout; closes fg-125 D5; D3 done in fg-136 (#520, `de717bea`). fg-135 D1-D2 remain deferred. |
