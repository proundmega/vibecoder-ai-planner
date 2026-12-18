# 03 — Implementation (fg-150)

## Plan

1. Add Forgejo/Gitea `mergeReview` and capabilities; add provider tests for
   method mapping, head pin, error classification and post-merge SHA — verify
   `gitProviders.test.js`.
2. Wire merge queue/service tests for Gitea failed/green Jenkins checks and
   live local Gitea `verify-failure`/`verify-fix` — verify backend tests + live.
3. Add typed frontend merge client, `TicketMergeAction` in `TicketDetail` and
   Vitest coverage for phase/permission visibility, exact-SHA payload and
   success/error states — verify frontend tests/typecheck/build.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/providers/git/GitProvider.js` | MODIFY | Enable merge capability/methods for forgejo/gitea. |
| `backend/src/providers/git/forgejo.js` | MODIFY | Implement `mergeReview` with Gitea API, pinning and error mapping. |
| `frontend/src/api/git.ts` | MODIFY | Add typed `mergeTicketReview` wrapper. |
| `frontend/src/components/TicketMergeAction.vue` | CREATE | Merge button/state for approved tickets. |
| `frontend/src/views/TicketDetail.vue` | MODIFY | Mount Merge action and refresh ticket after merge. |
| Backend/frontend test files | CREATE/MODIFY | FR1–FR3/NFR1–NFR2 regression coverage. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | Forgejo/Gitea merge method mapping, head pin, post-merge SHA, errors, capabilities | `cd backend && npm test -- gitProviders.test.js` |
| FR2 | Backend unit + live | `backend/src/__tests__/mergeService.test.js`, `mergeQueueService.test.js`; local Gitea drill | Failed check blocks Gitea merge with 409 check_failed; green merge path calls provider; verify scripts | `cd backend && npm test -- mergeService.test.js mergeQueueService.test.js` + live |
| FR3 | Frontend unit | `frontend/src/__tests__/ticketMergeAction.test.ts`, `ticketDetail.test.js`, `gitApi.test.ts` | Visibility by phase/permission; exact SHA payload; success/queued/error states | `cd frontend && npm test -- --run ticketMergeAction.test.ts ticketDetail.test.js gitApi.test.ts` |
| NFR1 | Backend + Frontend | merge/route tests + UI tests | Deterministic gates preserved; no token exposed; reviewer cannot merge | `cd backend && npm test -- mergeService.test.js mergeQueueService.test.js` + frontend tests |
| NFR2 | Backend + Frontend | existing provider/merge/route suites; full suites | No schema/route break; GitHub/GitLab/unsupported behavior unchanged | full `npm test` backend/frontend |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent planning review | pending | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
