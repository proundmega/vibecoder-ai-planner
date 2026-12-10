# 03 — Implementation (fg-132)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Sequence token** — bump `loadSeq` on every `load()` and ignore a stale
   completion before any panel write — verify: overlap test.
2. **Guarded loading reset** — only the newest read clears `loading` —
   verify: overlap test asserts it stays true until the newest settles.
3. **Stale failure** — a superseded read that rejects must not paint an error —
   verify: second overlap test.
4. **Index the suite** — `PENDING.txt`, `HARNESS_ROADMAP.md` and fg-131 D1.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | `loadSeq` token; stale reads skip writes and the loading reset. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Force + filter overlap: stale success and stale failure. |
| `planning/DONE/fg-131-filter-failure/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-132. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-132-load-sequence/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | an older read resolving/rejecting after the force's read changes nothing | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR2 | Frontend unit | `mergeQueuePanel.test.ts` | `loading` stays true until the newest read settles | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the token placement and the force notice path. | — | — |
| 1 | reviewer | None blocking. Non-blocking: A1 implied the unmount path was guarded by `disposed`, but `load()` does not check it; a late list read only writes dead refs (no timers or DOM). | Corrected the A1 wording; the sequence token, loading ownership and stale-failure path are otherwise correct, and both regression tests fail (stale rows / stale error) without the guards. | approved; final head `7325eec9` (Jenkins #3); merged `2f28df0d` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `232f3e07` | Frontend 730/74; targeted 24; backend 3025; typecheck; lint 0 errors | Ignores superseded list reads with a sequence token; closes fg-131 D1. |
| 2026-12-10 | `f376d198` (Jenkins #1, #2) | Frontend 730/74; targeted 24; backend 3025; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-506 #1 and #2 SUCCESS. |
| 2026-12-10 | `7325eec9` (final docs head; Jenkins #3) | Frontend 730/74; targeted 24; backend 3025; typecheck; lint 0 errors | Final docs head; Jenkins PR-506 #3 SUCCESS. |
| 2026-12-10 | `2f28df0d` (merged tree, on fg-51 `fda5c052`) | Frontend 730/74; targeted 24; backend 3049/212; typecheck; lint 0 errors; planning 0 warnings | Merged as #506 on the advanced master; merged-tree rerun after fg-51 slice 2; closes fg-131 D1; fg-132 D1-D2 remain deferred. |
