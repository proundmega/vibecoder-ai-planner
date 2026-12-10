# 03 — Implementation (fg-131)

> **Light suite:** use with the lightweight `00`; requirements live here.

## Plan

1. **Track the applied filter** — record the filter that produced the current
   rows on a successful read — verify: successful-read tests stay green.
2. **Revert on failure** — restore the applied filter (and keep the rows) when
   the read rejects, only if the selection still matches the failed request —
   verify: filtered-failure and failed-refresh tests.
3. **Index the suite** — `PENDING.txt`, `HARNESS_ROADMAP.md` and fg-127 D3.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/MergeQueuePanel.vue` | MODIFY | `appliedFilter` ref; set on success, revert the selection on failure. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | MODIFY | Filtered-read failure and failed-refresh cases. |
| `planning/DONE/fg-127-queue-status-filter/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-131. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-131-filter-failure/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | a failed filtered read reverts the select and keeps the rows; a failed refresh leaves both unchanged | `cd frontend && npm test -- --run mergeQueuePanel` |
| NFR1 | Frontend | full suite, typecheck, lint | no backend diff; types and suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the revert guard and the successful path. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | `74661a67` | Frontend 728/74; targeted 22; backend 3025; typecheck; lint 0 errors | Reverts the status selection and keeps the rows when a filtered read fails; closes fg-127 D3. |
| 2026-12-10 | `9563926d` (Jenkins #1, #2) | Frontend 728/74; targeted 22; backend 3025; typecheck; lint 0 errors | Docs head with the suite and results; Jenkins PR-504 #1 and #2 SUCCESS. |
