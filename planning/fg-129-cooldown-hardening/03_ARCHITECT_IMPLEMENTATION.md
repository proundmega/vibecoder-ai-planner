# 03 — Implementation (fg-129)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Unmount guard** — set `disposed` in `onUnmounted` and short-circuit the
   cooldown start after it — verify: deferred 429 rejected post-unmount leaves
   no timer.
2. **Deterministic lifecycle tests** — fake timers + a `$nextTick` settle helper;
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

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `4aba5872` | Frontend 725/74; targeted 19; backend 2987; typecheck; lint 0 errors | Guards the post-unmount force 429 and makes the cooldown lifecycle tests deterministic; closes fg-128 D4. |
| 2026-12-10 | `44667378` (Jenkins #1, #2) | Frontend 725/74; targeted 19; backend 2987; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-499 #1 and #2 SUCCESS. |
