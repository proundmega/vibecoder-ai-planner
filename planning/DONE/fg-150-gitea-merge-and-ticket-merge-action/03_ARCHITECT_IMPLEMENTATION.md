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
| `frontend/src/views/TicketDetail.vue` | MODIFY | Mount Merge action and refresh ticket/CI after merge. |
| `frontend/src/components/TicketCiPanel.vue` | MODIFY | Reload builds/review checks when the ticket refresh key changes after merge. |
| `backend/src/__tests__/gitProviders.test.js` | MODIFY | FR1 provider merge mapping, errors, post-merge SHA and capabilities. |
| `backend/src/__tests__/mergeService.test.js`, `mergeQueueService.test.js` | MODIFY | FR2 Gitea green-check merge and unsupported-provider fail-closed. |
| `frontend/src/__tests__/ticketMergeAction.test.ts` | CREATE | FR3 visibility, confirm payload, success/queued/already-merged/error states. |
| `frontend/src/__tests__/ticketDetail.test.js`, `git.test.js`, `ticketCiPanel.test.ts` | MODIFY | FR3 ticket mount/refresh, typed client payload and CI refresh coverage. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | Forgejo/Gitea merge method mapping, head pin, post-merge SHA, fail-closed missing/failed read-back, redacted/bounded errors, capabilities | `cd backend && npm test -- gitProviders.test.js` |
| FR2 | Backend unit + live | `backend/src/__tests__/mergeService.test.js`, `mergeQueueService.test.js`; local Gitea disposable repo | Failed check blocks Gitea merge with 409 check_failed; green merge path calls provider; wrong-head rejected and pinned-head merge + post-merge SHA verified live | `cd backend && npm test -- mergeService.test.js mergeQueueService.test.js` + live provider check |
| FR3 | Frontend unit | `frontend/src/__tests__/ticketMergeAction.test.ts`, `ticketDetail.test.js`, `git.test.js`, `ticketCiPanel.test.ts` | Visibility by phase/permission; exact SHA payload; success/queued/error states; ticket and CI refresh | `cd frontend && npm test -- --run ticketMergeAction.test.ts ticketDetail.test.js git.test.js ticketCiPanel.test.ts` |
| NFR1 | Backend + Frontend | merge/route tests + UI tests | Deterministic gates preserved; no token exposed; reviewer cannot merge | `cd backend && npm test -- mergeService.test.js mergeQueueService.test.js` + frontend tests |
| NFR2 | Backend + Frontend | existing provider/merge/route suites; full suites | No schema/route break; GitHub/GitLab/unsupported behavior unchanged | full `npm test` backend/frontend |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent implementation review (session `ses_d758658f2ffe2YNpu5l9s2S5nK`) | 2 blocking: post-merge read fail-open on read error/null; verification matrix named nonexistent `gitApi.test.ts` | Fixed in `92f1d8a7` (fail-closed/retryable read-back, bounded redaction, new tests) and docs update `a0fac42a` (`git.test.js` matrix, CI refresh, evidence/checkboxes); non-blocking notes reconciled | Re-reviewed at `a0fac42a`: no blocking findings |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-18 | `92f1d8a7` | Backend `npm test` 240 suites / 3390 tests; targeted provider/merge/queue tests 217 tests; backend lint 0 errors; frontend `npm test -- --run` 82 files / 798 tests; targeted UI/client/CI tests; frontend typecheck/lint/build; live local Gitea disposable merge (wrong-head rejected, pinned-head merge + post-merge SHA verified, cleanup complete); credential hygiene and planning checks | Implementation PR #597 in review; tests passed after review fixes |
| 2026-12-30 | `7f003722` | Merge evidence: PR #597 merged as `7f003722`; existing verification evidence above retained; no new test run recorded | Merged (PR #597); suite moved to `DONE/` and index labels reconciled |
