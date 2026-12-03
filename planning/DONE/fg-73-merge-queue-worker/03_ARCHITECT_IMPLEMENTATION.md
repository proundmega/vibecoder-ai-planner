# 03 — Implementation (fg-73)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Due-project selection** — `dueProjects` groups queued rows by project,
   oldest first, capped at 5 (max 20) — verify: `mergeQueueService.test.js`.
2. **Worker pass** — `processDue` calls the normal `processNext` once per
   project and isolates failures — verify: unit + real PG.
3. **Opt-in tick** — `MERGE_QUEUE_INTERVAL_SECONDS` (default 0, 10–3600 when
   enabled) in `index.js`, `.env.example` and Compose — verify: code review +
   planning check.
4. **Evidence** — advance fg-36 D14 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/services/MergeQueueService.js` | MODIFY | `dueProjects`, `processDue`, bounded/error-isolated worker pass. |
| `backend/src/index.js` | MODIFY | opt-in interval worker with clamped seconds. |
| `.env.example`, `docker-compose.yml` | MODIFY | document/forward `MERGE_QUEUE_INTERVAL_SECONDS`. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | due selection/bound, merged/failed/busy, per-project error isolation. |
| `backend/src/__tests__/integration/mergeQueue.integration.test.js` | MODIFY | worker drains a real queued project; empty queue. |
| `planning/fg-73-merge-queue-worker/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements and status. |
| `planning/fg-73-merge-queue-worker/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and result. |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D14 points at fg-73. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | index the new suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Service unit | `backend/src/__tests__/mergeQueueService.test.js` | due projects ordered oldest-first and filtered to `queued` (SQL assertions), capped at 20 | `cd backend && npx jest src/__tests__/mergeQueueService.test.js` |
| FR1 | Service unit | `mergeQueueService.test.js` | merged/failed counts from one pass and a per-project busy reason | same |
| FR2 | Real PG | `backend/src/__tests__/integration/mergeQueue.integration.test.js` | a queued project is drained through `processNext` and marked merged; the human-approval/checks/audit gate is covered by `mergeService.test.js` | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js` |
| FR3 | Service unit | `mergeQueueService.test.js` | a thrown project is counted and the next project still runs; a confirmed merge with a recording failure is not counted as failed | same |
| NFR1 | Service unit | `mergeQueueService.test.js` | one attempt per project; bounded selection; empty/busy skipped | same |
| NFR2 | Real PG | `integration/mergeQueue.integration.test.js` | only queued projects are selected (SQL assertion); the normal gate/merge/audit path is covered by `mergeService.test.js` | same |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/mergeQueueService.test.js
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/mergeQueue.integration.test.js
cd backend && npm test
cd backend && npm run lint
cd frontend && npm test -- --run
cd frontend && npm run typecheck
cd frontend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | pending | pending |
| 1 | independent reviewer | `processDue` counted a confirmed merge whose recording failed as both merged and failed; the verification matrix claimed coverage the tests did not provide (throw was the last project, no SQL order/status assertion, the real-PG test mocks the gate). | Count `failed` only when the merge did not succeed; add the after-throw and recording-failure tests and the SQL status/order assertions; point the gate/audit claim at `mergeService.test.js`. | passed at `a81be996`; merged `e7ab5ccc` (#354) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | `d0135911` | Backend 2723; real PG 283 (1 skipped); frontend 665; lint 0 errors | FR1/FR2/FR3/NFR1/NFR2 pass: due projects are ordered oldest-first and capped at 20, one `processNext` runs per project, merged/failed counts and per-project busy reasons are returned, one project error is isolated, and a real queued project is drained while an empty queue reports zero. The worker is off by default; the manual route and every merge gate are unchanged. No migration, API or auth change. |
| 2026-12-03 | `a81be996` | `mergeQueueService.test.js` 37/37; lint clean | Confirmed merges are not double-counted as failures; a throw before the last project, a recording failure, and the queued/order SQL are covered; the gate/audit evidence points at the existing `mergeService.test.js`. |
| 2026-12-03 | `e7ab5ccc` | Jenkins PR-354 #6 SUCCESS; mergeQueue 37/37 | Merged as #354; the worker slice of fg-36 D14 is complete, with D1/D2 still deferred. |
