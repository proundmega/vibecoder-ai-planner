# 03 — Implementation (fg-130)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Module-level restore** — add `afterEach(() => vi.useRealTimers())` next to
   the auto-unmount hook — verify: the suite passes in default and shuffled
   order.
2. **Drop the local restore** — remove the unmount case's `try/finally`
   `vi.useRealTimers()` — verify: the unmount test still asserts a zero timer
   count.
3. **Close fg-129 D2** — the register points at this suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Module-level `afterEach` timer restore; remove the local `finally`. |
| `planning/DONE/fg-129-cooldown-hardening/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-130. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-130-timer-hygiene/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | 20 cases pass with the restore in `afterEach`, including the unmount case | `cd frontend && npm test -- --run mergeQueuePanel --sequence.shuffle` |
| NFR1 | Frontend | full suite, typecheck, lint | no source diff outside the test file | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; the change is the reviewer-identified fg-129 D2 nit. | — | — |
| 1 | reviewer | None blocking. Non-blocking: A2 and the FR1 matrix said 19 cases, but the new guard makes 20; the guard also only proves the hook in default order, since a shuffled placement before the first fake-timer case would pass trivially. | Corrected the count to 20; the guard's default-order check is sufficient for CI. Verified the guard fails (fake timers true) when the `afterEach` hook is removed. | approved; final head `65cf765c` (Jenkins #3); merged `6ed4eee2` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `d69f9248` | Frontend 726/74; targeted 20 default + shuffled; backend 3025; typecheck; lint 0 errors | Restores real timers after every cooldown test and asserts it; closes fg-129 D2. |
| 2026-12-10 | `b0aa3aa3` (Jenkins #1, #2) | Frontend 726/74; targeted 20 default + shuffled; backend 3025; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-501 #1 and #2 SUCCESS. |
| 2026-12-10 | `65cf765c` (final docs head; Jenkins #3) | Frontend 726/74; targeted 20 default + shuffled; backend 3025; typecheck; lint 0 errors | Final docs head; Jenkins PR-501 #3 SUCCESS. |
| 2026-12-10 | merged `6ed4eee2` | Frontend 726/74; targeted 20 default + shuffled; backend 3025; typecheck; lint 0 errors | Merged as #501; closes fg-129 D2. fg-130 D1 remains deferred. |
