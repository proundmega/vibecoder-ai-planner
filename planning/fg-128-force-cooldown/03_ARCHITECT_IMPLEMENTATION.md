# 03 — Implementation (fg-128)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Cooldown state** — parse `rateLimitInfo.retryAfter` from a 429 and start a
   1s ticker — verify: component test.
2. **Controls + notice** — show the remaining seconds and disable Force now /
   Confirm force; clear at zero — verify: component test.
3. **Cleanup + errors** — clear the timer on restart/unmount; non-429 keeps the
   error path — verify: component tests.
4. **Index the suite** — `PENDING.txt`, `HARNESS_ROADMAP.md` and fg-121 D2.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | Cooldown state/ticker, warning line, disabled force controls, unmount cleanup. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Fake-timer countdown, re-enable, restart and non-429 cases. |
| `planning/DONE/fg-121-force-rate-limit/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-128. |
| `planning/DONE/fg-125-merge-queue-ui/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-128. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-128-force-cooldown/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | 429 starts the countdown, disables Force now, re-enables at zero; 403 still errors | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; timer cleanup and restart covered; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the timer cleanup, the restart and the non-429 path. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `142ffc0d` | Frontend 723/74; targeted 17; backend 2987; typecheck; lint 0 errors | Adds the 429 cooldown countdown, disabled force controls and cleanup; closes fg-121 D2 / fg-125 D2. |
| 2026-12-10 | `4d646c51` (Jenkins #1) | Frontend 723/74; targeted 17; backend 2987; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-495 #1 SUCCESS. |
