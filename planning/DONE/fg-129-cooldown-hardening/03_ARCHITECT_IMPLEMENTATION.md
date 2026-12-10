# 03 — Implementation (fg-129)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Unmount guard** — set `disposed` in `onUnmounted` and short-circuit the
   cooldown start after it — verify: deferred 429 rejected post-unmount leaves
   no timer.
2. **Deterministic lifecycle tests** — fake timers + `flushPromises`;
   assert the tick text, the re-enable with zero timers, and a restart with
   exactly one timer — verify: component tests.
3. **Index the suite** — `PENDING.txt`, `HARNESS_ROADMAP.md` and fg-128 D4.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | `disposed` flag; skip `startCooldown` and the 429 branch after unmount. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Fake-timer countdown, expiry, restart and unmount-guard cases. |
| `planning/DONE/fg-128-force-cooldown/00_ARCHITECT_CHECKLIST.md` | MODIFY | D4 points at fg-129. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-129-cooldown-hardening/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | a deferred 429 rejected after unmount schedules no timer | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR2 | Frontend unit | `mergeQueuePanel.test.ts` | fake-time ticks, re-enable at zero with no timer, restart leaves one timer | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the unmount guard and the fake-timer settle helper. | — | — |
| 1 | reviewer | None blocking. Non-blocking: A1/A2 and the plan named a `$nextTick` settle helper the tests do not use (they use `flushPromises`, which captures the real `setImmediate` at import), and the first two fake-timer tests do not restore real timers in `afterEach`. | Corrected the assumptions/plan wording and tracked the timer restoration as D2. The unmount guard, fake-timer expiry and single-timer restart are verified; the regression test fails (1 vs 0 timers) when both guards are removed. | approved; final head `d5f6fa55` (Jenkins #3); merged `cf6c6eaf` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `4aba5872` | Frontend 725/74; targeted 19; backend 2987; typecheck; lint 0 errors | Guards the post-unmount force 429 and makes the cooldown lifecycle tests deterministic; closes fg-128 D4. |
| 2026-12-10 | `44667378` (Jenkins #1, #2) | Frontend 725/74; targeted 19; backend 2987; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-499 #1 and #2 SUCCESS. |
| 2026-12-10 | `d5f6fa55` (final docs head; Jenkins #3) | Frontend 725/74; targeted 19; backend 2987; typecheck; lint 0 errors | Final docs head; Jenkins PR-499 #3 SUCCESS. |
| 2026-12-10 | `cf6c6eaf` (merged tree, on fg-51 `c8f15f6f`) | Frontend 725/74; targeted 19; backend 3025/211; typecheck; lint 0 errors; planning 0 warnings | Merged as #499 on the advanced master; merged-tree rerun after fg-51; closes fg-128 D4; D2 done in fg-130 (#501, `6ed4eee2`). fg-129 D1 remains deferred. |
