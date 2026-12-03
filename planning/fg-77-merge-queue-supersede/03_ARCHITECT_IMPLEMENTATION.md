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
| FR1 | Service unit | `backend/src/__tests__/mergeQueueService.test.js` | `FR1 supersedes a still-queued entry for a newer head` | `cd backend && npx jest src/__tests__/mergeQueueService.test.js` |
| FR1 | Route | `backend/src/__tests__/gitRoutes.test.js` | `merges an approved review for the owner`; `returns 202 when the merge is queued behind an active entry`; `returns superseded: null when no queued entry was replaced` | `cd backend && npx jest src/__tests__/gitRoutes.test.js` |
| FR1 | Real PG | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | `FR1 supersedes a still-queued entry when a newer head is approved`; `FR1 leaves the queued entry when the request is not in human_approval`; `FR1 leaves the queued entry when the new head is not approved` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js` |
| FR2 | Service unit | `mergeQueueService.test.js` | `refuses a different head while an entry is merging` | same |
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
| 0 | primary | pending | pending | pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| pending | pending | pending | pending |
