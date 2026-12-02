# 03 — Implementation (fg-69)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Bounded batch loop** — a sweep runs up to `maxBatches` full due-row
   batches, stopping on an empty or short batch; side-effect reconciles stay
   once per tick — verify: `postMergeVerificationService.test.js`.
2. **Config** — `MERGE_VERIFY_MAX_BATCHES` (default 5, clamped 1–20) in
   `index.js`, `.env.example` and Compose — verify: code review + planning
   check.
3. **Evidence** — close fg-36 D15 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/PostMergeVerificationService.js` | MODIFY | `clampBatches`; loop up to `maxBatches`; return `batches`. |
| `backend/src/index.js` | MODIFY | read and pass `MERGE_VERIFY_MAX_BATCHES`. |
| `.env.example`, `docker-compose.yml` | MODIFY | document/forward the new variable. |
| `backend/src/__tests__/postMergeVerificationService.test.js` | MODIFY | multi-batch drain, short-batch stop, cap/clamp. |
| `planning/fg-69-verify-sweep-throughput/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements and status. |
| `planning/fg-69-verify-sweep-throughput/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and result. |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D15 points at fg-69. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | index the new suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Service unit | `backend/src/__tests__/postMergeVerificationService.test.js` | two full batches + a 5-row third batch → 45 rows, 3 batches; empty stops | `cd backend && npx jest src/__tests__/postMergeVerificationService.test.js` |
| FR2 | Service unit | `postMergeVerificationService.test.js` | `maxBatches=99` caps at 20; `0` clamps to one batch | same |
| NFR1 | Service unit | `postMergeVerificationService.test.js` | per-row failure still lets the sweep finish and counts an error | same |
| NFR2 | Service unit | `postMergeVerificationService.test.js` | existing result fields and the once-per-tick reconciles are unchanged | same |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/postMergeVerificationService.test.js
cd backend && npm test
cd backend && npm run lint
cd frontend && npm test -- --run
cd frontend && npm run typecheck
cd frontend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | Blocking: the acceptance supplied only 20 + 5 rows and asserted 25 / 2, while `00`/`03` required two full 20-row batches plus a short batch (45 rows). The service counts every non-empty batch, so 20 + 20 + 5 is 45 / 3. | Added the second full batch and a 5-row third batch; assert 45 rows / 3 batches (45 `runOne` calls) and aligned `00`/`03`/the PR body. Merged master after the fg-68 closeout (#346). | passed at `498c1500`; merged as `712f8215` (#349) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `cf4ff5b9` | Backend 2704; real PG 276 (1 skipped); frontend 653; lint 0 errors | FR1/FR2/NFR1/NFR2 pass: two full batches plus a 5-row third batch process 45 rows in 3 batches, an empty batch stops, `maxBatches=99` caps at 20 and `0` clamps to one, per-row failures stay isolated, and the once-per-tick reconciles/result fields are unchanged. `MERGE_VERIFY_MAX_BATCHES` is documented and forwarded. No migration, API or auth change. |
| 2026-12-02 | `a3af6267` (review fix; merged master `4671af18`) | Backend 2704; lint 0 errors; planning check 15 | Review fix: the acceptance now supplies two full 20-row batches plus a 5-row third batch and asserts 45 rows / 3 batches (45 `runOne` calls); `00`, `03` and the PR body were aligned. The branch merged `origin/master` after the fg-68 closeout (#346), so the PR is no longer conflicting. |
| 2026-12-02 | #350 closeout | `node planning/check-planning.js`; docs only | Moved to `DONE/`, marked done, closed fg-36 D15, corrected the recorded overage to 258 / 23 and filled the fg-68 review record. No behavior change. |
