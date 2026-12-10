# 03 — Implementation (fg-127)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Filter state + select** — add a `statusFilter` ref and an All/status select
   in the panel header — verify: component tests.
2. **Query wiring** — `load()` sends `status` only when set; Refresh keeps it —
   verify: component tests.
3. **Index the suite** — `PENDING.txt`, `HARNESS_ROADMAP.md` and fg-125 D4.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | Status filter select and query wiring. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Default/selected/cleared query assertions. |
| `planning/DONE/fg-125-merge-queue-ui/00_ARCHITECT_CHECKLIST.md` | MODIFY | D4 points at fg-127. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-127-queue-status-filter/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | default omits status; selection sends it; clearing omits it; refresh keeps it | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the query wiring and the kept filter on refresh. | — | — |
| 1 | reviewer | None blocking. Non-blocking: a failed filtered read keeps the previous filter's rows under the new selection (tracked as D3); the docs named the ref `status` instead of `statusFilter`. | Corrected the ref name in the docs and recorded D3; the query wiring and tests are otherwise correct. | approved; final head `3958daab` (Jenkins #3); merged `23219bc3` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `333df60c` | Frontend 722/74; targeted 27; backend 2987; typecheck; lint 0 errors | Adds the status filter and query wiring; closes fg-125 D4. |
| 2026-12-10 | `504fa458` (Jenkins #1) | Frontend 722/74; targeted 27; backend 2987; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-493 #1 SUCCESS. |
| 2026-12-10 | `3958daab` (final docs head; Jenkins #3) | Frontend 722/74; targeted 27; backend 2987; typecheck; lint 0 errors | Final docs head; Jenkins PR-493 #3 SUCCESS. |
| 2026-12-10 | merged `23219bc3` | Frontend 722/74; targeted 27; backend 2987; typecheck; lint 0 errors | Merged as #493; closes fg-125 D4; D3 done in fg-131 (#504, `783893fa`). fg-127 D1-D2 remain deferred. |
