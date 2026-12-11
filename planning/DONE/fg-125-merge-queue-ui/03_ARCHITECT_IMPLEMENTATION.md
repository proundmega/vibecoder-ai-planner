# 03 — Implementation (fg-125)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **API module** — add typed `fetchMergeQueue`/`forceMergeQueueEntry` wrappers
   over the existing routes — verify: component tests mock the module and the
   API test asserts URL/query building.
2. **Panel** — list rows with status, retry time and last error; two-step
   force; loading/empty/error states — verify: component tests.
3. **Tab wiring** — add the inline "Merge Queue" tab to `ProjectDetail.vue` —
   verify: routing test.
4. **Index the suite** — `PENDING.txt` and `HARNESS_ROADMAP.md`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/api/mergeQueue.ts` | CREATE | Entry and typed force-result, list (optional status/limit) and force wrappers. |
| `frontend/src/components/MergeQueuePanel.vue` | CREATE | Table, states, two-step force and error handling. |
| `frontend/src/views/ProjectDetail.vue` | MODIFY | New inline "Merge Queue" tab rendering the panel. |
| `frontend/src/__tests__/mergeQueuePanel.test.ts` | CREATE | FR1/FR2 component tests. |
| `frontend/src/__tests__/mergeQueueApi.test.ts` | CREATE | URL/query and error propagation tests. |
| `frontend/src/__tests__/projectDetailRouting.test.ts` | MODIFY | Tab renders the panel. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-125-merge-queue-ui/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | rows, empty, error-with-retry, refresh, refresh-failure retention and no empty text on a load error | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR2 | Frontend unit + API | `mergeQueuePanel.test.ts`, `mergeQueueApi.test.ts` | confirm posts and refreshes; `processed:false`/gate-error bodies; hidden for non-queued; 403/404/409/429 and client error propagation | same |
| NFR1 | Frontend + API | `mergeQueueApi.test.ts` + typecheck/lint/full suite | list query/force URL and no backend diff; types, lint and the frontend suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the tab wiring, the two-step confirm and the error paths. | — | — |
| 1 | reviewer | The force result was ignored: HTTP 200 with `processed:false` (busy/empty) or a gate `error` rendered as success. The error banner and the empty state rendered together. The branch/evidence were behind master `f90c04c8`, and 404/409, manual refresh and client error propagation were untested. | Typed `MergeQueueForceResult` and surface `processed:false`/gate `error` as not-success; made the error/empty states exclusive and kept loaded rows on a failed refresh; merged master `f90c04c8`; added 404/409, `processed:false`, gate-error, refresh, retention and propagation tests. Non-blocking: `MergeQueueForceResult.stale` is typed boolean while the backend returns an array (unused; tracked as D6). | approved; final head `cf86725d` (Jenkins #7); merged `f94f0290` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-09 | `f47850f7` | Frontend 710/74; targeted 15; backend 2978; typecheck; lint 0 errors | Adds the merge-queue panel, typed API wrapper and Force-now control; closes fg-118 D3. |
| 2026-12-09 | `7f4a5f47` (Jenkins #1) | Frontend 710/74; targeted 15; backend 2978; typecheck; lint 0 errors | Docs head with the suite and first results; Jenkins PR-484 #1 SUCCESS. |
| 2026-12-09 | `664946f9` (merge master) | Frontend 710/74; backend 2978; planning 10 suites / 8 templates | Merges master `f90c04c8` (fg-50 planning checker) before the review fixes; no conflict and the new checker passes. |
| 2026-12-09 | `93263921` (Jenkins #6) | Frontend 717/74; targeted 22; backend 2978; typecheck; lint 0 errors | Review round 1: typed force result, `processed:false`/gate-error reporting, exclusive error/empty states, rows retained on refresh failure, 404/409/refresh/client-error tests; Jenkins PR-484 #6 SUCCESS on the merged tree. |
| 2026-12-09 | `cf86725d` (final docs head; Jenkins #7) | Frontend 717/74; targeted 22; backend 2978; typecheck; lint 0 errors | Final docs head; Jenkins PR-484 #7 SUCCESS. |
| 2026-12-09 | merged `f94f0290` | Frontend 717/74; targeted 22; backend 2978; typecheck; lint 0 errors | Merged as #484; closes fg-118 D3; D2/D3/D4/D5/D6 closed in fg-128/fg-133/fg-127/fg-135/fg-126; fg-125 D1 remains deferred. |
