# 03 — Implementation (fg-67)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Read a review by number** — add `GitProjectService.getReviewRequestByNumber`
   for the revert PR/MR, reusing the provider read used by the ticket review —
   verify: `gitProjectService.test.js`.
2. **Reconcile active incidents** — complete a merged revert, reopen a closed
   one, leave open/provider-error rows for the next sweep, bounded and
   idempotent — verify: `postMergeRollbackService.test.js`,
   `integration/postMergeRollback.integration.test.js`.
3. **Run on the existing tick** — call `reconcile()` beside the verification
   sweep; `MERGE_VERIFY_INTERVAL_SECONDS=0` disables both — verify:
   `index.js`.
4. **Evidence** — close fg-36 D16 on merge — verify: `planning/check-planning.js`.
5. **Closeout** — renumber `fg-64` → `fg-67` to avoid the webhook-settings
   collision and move the suite to `DONE/` — verify: `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/GitProjectService.js` | MODIFY | `getReviewRequestByNumber`; `getReviewRequest` reuses the same provider read. |
| `backend/src/services/PostMergeRollbackService.js` | MODIFY | `reconcile()` (bounded, terminal guard), complete/reopen updates and deduped audits. |
| `backend/src/index.js` | MODIFY | run `reconcile()` on the post-merge sweep tick. |
| `backend/src/__tests__/postMergeRollbackService.test.js` | MODIFY | merged/closed/open/provider-error/malformed/race cases. |
| `backend/src/__tests__/gitProjectService.test.js` | MODIFY | by-number read and invalid-number refusal. |
| `backend/src/__tests__/integration/postMergeRollback.integration.test.js` | MODIFY | real-PG completion, reopen, open/error, concurrent-sweep guard. |
| `planning/DONE/fg-67-merge-revert-confirmation/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements, assumptions and status. |
| `planning/DONE/fg-67-merge-revert-confirmation/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and result. |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D16 points at fg-67 and is marked done. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | index the suite and close fg-36 D16. |
| `planning/THREE_WORKER_PLANS.md` | MODIFY | record the lane size under the new ID. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Service unit | `backend/src/__tests__/postMergeRollbackService.test.js` | merged revert → `rolled_back`, timestamps, one deduped audit | `cd backend && npx jest src/__tests__/postMergeRollbackService.test.js` |
| FR1 | Real PG | `backend/src/__tests__/integration/postMergeRollback.integration.test.js` | persisted `rolled_back`/`closed_at` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/postMergeRollback.integration.test.js` |
| FR2 | Service unit | `postMergeRollbackService.test.js` | closed revert → `open`, rollback fields cleared, error + audit | same |
| FR2 | Real PG | `integration/postMergeRollback.integration.test.js` | persisted reopen and retryable state | same |
| NFR1 | Service unit | `postMergeRollbackService.test.js` | terminal-guard race and non-active row are not completed | same |
| NFR1 | Real PG | `integration/postMergeRollback.integration.test.js` | two concurrent sweeps complete once and audit once | same |
| NFR2 | Service/real PG | both rollback test files | provider error keeps the incident and counts an error; open revert is untouched | same |
| — | Service unit | `gitProjectService.test.js` | by-number read normalizes provider/URL; invalid number is refused | `cd backend && npx jest src/__tests__/gitProjectService.test.js` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/postMergeRollbackService.test.js src/__tests__/gitProjectService.test.js
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/postMergeRollback.integration.test.js
cd backend && npm test
cd backend && npm run lint
cd frontend && npm test -- --run
cd frontend && npm run typecheck
cd frontend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | none (D5–D7 deferred; matrix/index/bookkeeping notes fixed in the closeout) | merged as `91c5b1c8` (#338) | `cce891c` |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `2c596c0b` (reviewed at `cce891c`), merged as `91c5b1c8` (#338) | Backend 2678; real PG 272 (1 skipped); frontend 636; lint 0 errors | FR1/FR2/NFR1/NFR2 pass: a merged revert closes the incident (`rolled_back`, timestamps, deduped audit), a revert closed without merging reopens it with its URL cleared, an open revert or provider error keeps it for the next sweep, and concurrent sweeps complete/audit once. `getReviewRequestByNumber` reads the revert review and refuses an invalid number. The end-to-end flow with the real phase/audit services kept the ticket `reverted`/`in_progress`. No migration, API or auth change. |
| 2026-12-02 | #341 closeout | `node planning/check-planning.js`; docs and comments only | Renumbered `fg-64` → `fg-67` to avoid the webhook-settings collision, moved to `DONE/`, marked done and closed fg-36 D16. No behavior change. |
