# 03 — Implementation (fg-77)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Gate the supersede** — lock the ticket, require `human_approval` and
   `reviewed_sha === review.headSha`, and require a mergeable review before any
   cancel — verify: unit + real PG (unapproved head and wrong phase).
2. **Make it atomic** — re-read the active row under the ticket lock, cancel,
   and insert in one `db.transaction`; an insert failure rolls the cancel back —
   verify: real PG FK-failure test.
3. **Report it** — return `superseded` from `enqueue`/`request`, the `200`/`202`
   controller responses, and the OpenAPI schema/client — verify: route test.
4. **Index and evidence** — advance `fg-73` D2 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | `supersedeQueued` transaction, phase/head/mergeable preflight, `superseded` in `enqueue`/`request`, shared insert SQL. |
| `backend/src/controllers/gitController.js` | MODIFY | `superseded` on the `200` and `202` merge responses. |
| `backend/src/api/git.js` | MODIFY | Document the supersede behavior and the `superseded` response field. |
| `backend/src/api/openapi-generated.json`, `frontend/src/api/generated/services/GitService.ts` | MODIFY | Regenerated spec/client. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | Supersede, unapproved head, wrong phase, non-mergeable review, insert failure. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | Real-PG supersede + gate delegation, `request` regression, unapproved head, rollback, merging refusal. |
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | `superseded` on `200`/`202` and `null` when absent. |
| `planning/fg-77-merge-queue-supersede/*` | CREATE | This suite. |
| `planning/DONE/fg-73-merge-queue-worker/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 scheduled with fg-77. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Service unit | `backend/src/__tests__/mergeQueueService.test.js` | `FR1 supersedes a still-queued entry for a newer head`; `FR1 propagates superseded from a processed merge`; `FR1 propagates superseded when the new entry stays queued` | `cd backend && npx jest src/__tests__/mergeQueueService.test.js` |
| FR1 | Route | `backend/src/__tests__/gitRoutes.test.js` | `merges an approved review for the owner`; `returns 202 when the merge is queued behind an active entry`; `returns superseded: null when no queued entry was replaced` | `cd backend && npx jest src/__tests__/gitRoutes.test.js` |
| FR1 | Real PG | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | `FR1 supersedes a still-queued entry when a newer head is approved`; `FR1 leaves the queued entry when the request is not in human_approval`; `FR1 leaves the queued entry when the new head is not approved` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js` |
| FR2 | Service unit | `mergeQueueService.test.js` | `refuses a different head while an entry is merging`; `FR2 refuses when the locked re-read finds a merge in progress` | same |
| FR2 | Real PG | `integration/mergeQueue.integration.test.js` | `FR2 never supersedes a merge already in progress` | same |
| NFR1 | Service unit | `mergeQueueService.test.js` | `FR1 never supersedes when the new head is not approved`; `FR1 never supersedes outside the human_approval phase`; `FR1 refuses to supersede a review that is not mergeable`; `NFR1 propagates an insert failure after the cancel attempt` | same |
| NFR1 | Real PG | `integration/mergeQueue.integration.test.js` | `NFR1 rolls back the cancel when the new row cannot be inserted`; both phase rows survive; `processNext` delegates with the new head | same |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/mergeQueueService.test.js
cd backend && npx jest src/__tests__/gitRoutes.test.js
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js
cd backend && npm test
cd backend && npm run lint
cd frontend && npm run typecheck
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | B1: an unapproved new head could cancel a valid queued merge (the supersede ran before the phase/approved-SHA gate). B2: `superseded` was dropped by `request`/the controller and missing from OpenAPI. B3: suite-ID collision with #370. B4: cancel + insert were not atomic. | B1: the transaction locks the ticket and requires `human_approval` + `reviewed_sha === review.headSha`, plus a mergeable review; regression tests call `request` and `enqueue`. B2: `superseded` flows through `request`, both `200`/`202` responses, the spec/client and route tests. B3: renumbered to fg-77. B4: one transaction rolls back the cancel on insert failure (real-PG FK test). Non-blocking: risk medium, D2 scheduled, wording/matrix/JSDoc updated. | passed at `b27f5005`; merged `35a8bdd6` (#372) |
| 1 | primary (follow-up) | B2 regression was controller-only: `gitRoutes` mocks `request`, so the service could still drop `superseded`; the transaction re-read finding a `merging` row was not directly tested. | Added two service-level `request` tests (stubbed `enqueue`, processed and queued returns) that fail on the old destructuring, plus a unit test for the locked re-read seeing `merging`. The 202 model is a pre-existing codegen limitation and is left as-is. | passed at `b27f5005`; merged `35a8bdd6` (#372) |
| 2 | primary (follow-up) | The locked re-read test asserted only that the transaction client was not used for cancel/insert, so it also passed on the pre-fix code (no transaction at all). | The test now asserts the transaction ran, the ticket lock and active-row re-read used `client.query`, and the pool cancel was not called. Verified it fails on `87ea126d` (`-t "FR2 refuses when the locked re-read"` → 1 failed) and passes at the fix. | passed at `b27f5005`; merged `35a8bdd6` (#372) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `85b47ac4` | Backend 2775; real PG 291 (1 skipped); frontend 681; lint 0 errors | Initial service-level supersede: a queued row for a different head is cancelled with `QUEUE_SUPERSEDED` and the new row queues; a merging row stays busy. Review found the gate/atomicity/response gaps below. |
| 2026-12-03 | `f9e22e82` | Backend 2783; real PG 294 (1 skipped, 33 suites); frontend 681; lint 0 errors | Review fix: the supersede is gated on `human_approval` + the approved head + a mergeable review and runs in one ticket-locked transaction; `superseded` is returned by `request` and both merge responses (spec/client regenerated); unapproved/head-moved requests leave the queued row untouched (`request` regression); an insert failure restores it; the replacement still runs `processNext`/`MergeService` with the new pinned head. No migration, auth, permission or agent change. A later `061db218` only reworded one busy message. |
| 2026-12-03 | `671f0611` | Backend 2796; real PG 294 (1 skipped, 33 suites); frontend 681 | Follow-up review fix: service-level `request` tests with a stubbed `enqueue` assert `superseded` on both the processed and queued returns (they fail on the old destructuring), and the locked re-read finding a `merging` row is covered directly. Merged master (#371) with no behavior change. |
| 2026-12-03 | `3a146e66` | `mergeQueueService` 45/45; backend 2796 (unchanged) | Second follow-up: the locked re-read test now proves the transaction path ran (ticket lock + active-row re-read on `client.query`, no pool cancel). Confirmed failing on pre-fix `87ea126d` and passing at the fix. |
| 2026-12-03 | merged `35a8bdd6` | Jenkins PR-372 SUCCESS (final head `b27f5005`) | Merged as #372; closes `fg-73` D2. fg-77 D1 (dedicated supersede audit event) remains deferred; fg-36 D14 keeps only the retry/backoff item (fg-73 D1). |
