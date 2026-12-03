# 03 — Implementation (fg-75)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Supersede in enqueue** — a `queued` row for a different head is cancelled
   conditionally, then the new head is inserted — verify:
   `mergeQueueService.test.js`, real PG.
2. **Refuse in-flight rows** — `merging` (or a lost cancel race) stays busy and
   untouched — verify: unit + real PG.
3. **Index and evidence** — advance `fg-73` D2 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | Conditional cancel of a queued row for a different head; `superseded` in the enqueue result. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | Supersede, in-flight refusal, lost race, SQL parameters. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | Real-PG supersede keeps both rows; a `merging` row is never superseded. |
| `planning/fg-75-merge-queue-supersede/*` | CREATE | This suite. |
| `planning/DONE/fg-73-merge-queue-worker/00_ARCHITECT_CHECKLIST.md` | MODIFY | D2 points at fg-75. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Service unit | `backend/src/__tests__/mergeQueueService.test.js` | `FR1 supersedes a still-queued entry for a newer head` | `cd backend && npx jest src/__tests__/mergeQueueService.test.js` |
| FR1 | Real PG | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | `FR1 supersedes a still-queued entry when a newer head is approved` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js` |
| FR2 | Service unit | `mergeQueueService.test.js` | `refuses a different head while an entry is merging`; `FR2 refuses to supersede when a claim wins the race` | same |
| FR2 | Real PG | `integration/mergeQueue.integration.test.js` | `FR2 never supersedes a merge already in progress` | same |
| NFR1 | Real PG | `integration/mergeQueue.integration.test.js` | the cancelled row keeps its head/actor and the new row is `queued` | same |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/mergeQueueService.test.js
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | pending | pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-03 | `85b47ac4` | Backend 2775; real PG 291 (1 skipped, 33 suites); frontend 681; lint 0 errors | FR1/FR2/NFR1 pass: a queued row for a different head is cancelled with the new head recorded and the new row queues; a merging row and a lost cancel race stay busy and untouched; the cancelled row keeps its head/actor and both approvals remain in the phase history. The worker still selects only queued rows. No migration, API, auth or agent change. |
