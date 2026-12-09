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
| `frontend/src/api/mergeQueue.ts` | CREATE | Entry type, list (with optional status/limit) and force wrappers. |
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
| FR1 | Frontend unit | `mergeQueuePanel.test.ts` | rows, empty, error-with-retry and refresh | `cd frontend && npm test -- --run mergeQueuePanel` |
| FR2 | Frontend unit | `mergeQueuePanel.test.ts` | confirm posts and refreshes; hidden for non-queued; 403/404/409/429 messages | same |
| NFR1 | Frontend + API | `mergeQueueApi.test.ts` + typecheck/lint/full suite | list query/force URL and no backend diff; types, lint and the frontend suite pass | `cd frontend && npm run typecheck && npm run lint && npm test -- --run` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the tab wiring, the two-step confirm and the error paths. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-09 | `f47850f7` | Frontend 710/74; targeted 15; backend 2978; typecheck; lint 0 errors | Adds the merge-queue panel, typed API wrapper and Force-now control; closes fg-118 D3. |
| 2026-12-09 | `7f4a5f47` (Jenkins #1) | Frontend 710/74; targeted 15; backend 2978; typecheck; lint 0 errors | Docs head with the suite and first results; Jenkins PR-484 #1 SUCCESS. |
