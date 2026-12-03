# 03 — Implementation (fg-82)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.

## Plan

1. **Schema** — additive `attempts` / `next_attempt_at` plus the partial due
   index, registered last in `apply.js` — verify: migration run + rollback test.
2. **Retry transition** — `markRetry`, the attempt-aware failure branch and the
   `processDue.retried` counter — verify: unit + real PG.
3. **Due filters** — claim and worker selection skip a waiting entry — verify:
   unit SQL assertions + real PG.
4. **Config** — clamped env values in `.env.example` and Compose — verify:
   unit clamp tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/076_merge_queue_retry.sql` | CREATE | `attempts`, `next_attempt_at`, partial due index. |
| `backend/src/migrations/076_merge_queue_retry_rollback.sql` | CREATE | Drop the index and columns. |
| `backend/src/migrations/apply.js` | MODIFY | Register 076 after 075. |
| `backend/src/services/MergeQueueService.js` | MODIFY | `markRetry`, attempt/backoff helpers, claim/due filters, summary. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | Retry, cap, clamps, claim/due SQL, summary. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | Real-PG retry lifecycle + gate re-run. |
| `.env.example`, `docker-compose.yml` | MODIFY | Document/forward the two settings. |
| `planning/fg-82-merge-queue-retry/*` | CREATE | This suite. |
| `planning/DONE/fg-73-merge-queue-worker/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-82. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite. |

## Migration notes

- File: `076_merge_queue_retry.sql` + `_rollback.sql`.
- Apply order: last in `SQL_FILES`, after `075`.
- Backfill: none; the default makes existing rows immediately due.
- Rollback risk: dropping the columns leaves all rows processable as normal
  queued entries.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/mergeQueueService.test.js` | `FR1 requeues a retryable failure with backoff`; `FR1 preserves a provider-classified retryable failure at the cap` | `cd backend && npx jest src/__tests__/mergeQueueService.test.js --runInBand` |
| FR1 | Real PG | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | `FR1 retries a retryable failure until the cap` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js` |
| FR2 | Backend unit | `mergeQueueService.test.js` | `FR1 only claims a due entry and records the attempt`; `bounds and orders due projects by the oldest queued row` | same |
| FR2 | Real PG | `integration/mergeQueue.integration.test.js` | `FR1 retries…` (claim returns `empty` before the window) | same |
| FR3 | Backend unit | `mergeQueueService.test.js` | `FR1 stops retrying at the configured cap`; `normalizes an unknown raw error as a non-retryable 502` | same |
| FR3 | Real PG | `integration/mergeQueue.integration.test.js` | `FR1 retries…` (attempts 1→2→3, then `failed`) | same |
| NFR1 | Backend unit | `mergeQueueService.test.js` | `NFR1 counts a scheduled retry separately from a failure`; existing head-moved/approval tests | same |
| NFR1 | Real PG | `integration/mergeQueue.integration.test.js` | `FR1 retries…` (four `mergeability.check` calls) | same |
| NFR2 | Migration | `backend/src/__tests__/migrationRollback.test.js` | rollback file exists and drops the columns | `cd backend && npx jest src/__tests__/migrationRollback.test.js --runInBand` |
| NFR2 | Real PG | `npm run db:migrate` | 076 applies cleanly on the test database | `cd backend && DATABASE_URL=… npm run db:migrate` |
| NFR3 | Backend unit | `mergeQueueService.test.js` | `FR1 clamps the retry settings` | same |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the retry transition, cap, due filters and migration. | — | — |
| 1 | independent reviewer | Status records contradicted each other (`00` claimed merged, PENDING said in progress, deferred rows used a non-canonical state); the NFR1 real-PG test never asserted the four gate calls; the review record was a placeholder. | `00` now says implementation completed, PENDING/roadmap say In review (#385), the deferred rows use `scheduled`; the real-PG test asserts four `mergeability.check` calls, a future `next_attempt_at` and `dueProjects()` empty/due; this record is filled. Also fixed the fg-80 comment leftovers, the overage number, the assumption states and the index performance claim. | passed at `a47dc4d9`; merged `96eaf751` (#385) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `ce9eeda3` | Backend 2807; real PG 296 (1 skipped, 33 suites); migration rollback 5; lint 0 errors | FR1/FR2/FR3/NFR1/NFR2/NFR3 pass: a retryable failure requeues with a 60s first delay and a future `next_attempt_at`, is not claimable until due, reaches attempts 1→2→3 and then fails terminally; clamps and non-retryable behavior hold; the migration applies and its rollback drops only the new columns/index. Each attempt re-runs the mergeability gate. No route, auth, frontend or agent change. |
| 2026-12-03 | `78f91a0c` | `mergeQueueService` 50/50; real PG 16/16; planning 13 | Review fix: status alignment, future `next_attempt_at` and `dueProjects()` assertions, four gate-call assertions, fg-80 comment leftovers, validated assumption states and the claim/due index wording. |
| 2026-12-03 | merged `96eaf751` | Jenkins PR-385 SUCCESS (final head `a47dc4d9`) | Merged as #385; closes `fg-73` D1 and `fg-36` D14. D1 (broader retry classification), D2 (retry history) and D3 (manual bypass) remain deferred. |
