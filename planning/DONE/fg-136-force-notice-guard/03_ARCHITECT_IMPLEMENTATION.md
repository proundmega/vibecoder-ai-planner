# 03 — Implementation (fg-136)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Guard after the reloads** — re-check `disposed`/`props.projectId` after
   `Promise.all([load(), loadForced()])`, before the notice/warning/error writes
   — verify: switch-during-reload test.
2. **Close fg-135 D3** — the register points at this suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | Early return after the post-result reloads when the project changed or the panel unmounted. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | `FG-136 FR1` switch during the force reload. |
| `planning/DONE/fg-135-project-switch/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-136. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-136-force-notice-guard/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | a switch during the force's reload leaves no notice/error and only the new rows | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; the case is the reviewer-confirmed fg-135 D3 gap. | — | — |
| 1 | reviewer | None blocking; none non-blocking. Verified the FG-136 test fails with the post-reload guard removed (the #42 notice appears over project B's #99 rows) and passes with it. | Guard placement after the last await is correct; no later writes. | approved; final head `f24a955c` (Jenkins #4); merged `de717bea` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `7de529ae` | Frontend 748/75; targeted 35; backend 3056; typecheck; lint 0 errors | Guards the force notice across the post-result reloads; closes fg-135 D3. |
| 2026-12-10 | `a7a8f329` (Jenkins #1, #2) | Frontend 748/75; targeted 35; backend 3056; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-520 #1 and #2 SUCCESS. |
| 2026-12-10 | `f24a955c` (final docs head; Jenkins #4) | Frontend 748/75; targeted 35; backend 3056; typecheck; lint 0 errors | Final docs head; Jenkins PR-520 #4 SUCCESS. |
| 2026-12-10 | merged `de717bea` | Frontend 748/75; targeted 35; backend 3056; typecheck; lint 0 errors | Merged as #520; closes fg-135 D3. fg-136 D1 remains deferred. |
