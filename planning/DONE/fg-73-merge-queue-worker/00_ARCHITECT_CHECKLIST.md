---
id: "fg-73"
title: "Automatic Merge-Queue Worker"
status: done
priority: "P1"
effort: "Small"
scope: "Backend"
created: "2026-12-02"
updated: "2026-12-03"
pr: 354
branch: "feat/fg-70-merge-queue-worker"
depends_on: ["fg-36"]
---

# 00 — Automatic Merge-Queue Worker (fg-73)

> Lightweight suite: a small backend follow-up with no API/DB migration,
> auth/permission, or agent-boundary change. Use the full templates when any of
> those apply.

## Why this ticket exists

The DB merge queue only drains through the human-only
`POST /git/:projectId/merge-queue/process` route. A queued, approved merge waits
until someone calls it (fg-36 D14 / GitHub issue #330). This slice adds an
opt-in interval worker that drains due projects through the existing
`processNext` path; retry/backoff and stale-approval supersede stay deferred in
this suite. Renumbered from fg-70 because the merged webhook filter suite
(#355/#357) took that ID; the branch keeps its original name.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | An opt-in worker drains queued projects on an interval. | `processDue` selects up to 5 projects with a `queued` row (oldest first), calls `processNext` once per project, and returns counts; `MERGE_QUEUE_INTERVAL_SECONDS` default `0` (off), clamped 10–3600 when enabled. |
| FR2 | The worker uses the same merge path and safety gates as a manual request. | It calls `processNext` (stale reconciliation, pinned head, approval, checks, provider merge, audit, ticket transition); it never bypasses `MergeService` or enqueues a ticket. |
| FR3 | One project cannot block the rest of the tick. | A busy/empty queue is skipped, a failed merge is counted, and a thrown provider/DB error is isolated to that project; the remaining projects still run. |
| NFR1 | The worker is bounded and opt-in. | At most 5 projects per tick and one attempt per project; `0` disables the interval; the existing manual process route is unchanged. |
| NFR2 | No new merge can start without a human approval. | Only already-`queued` rows are eligible; the existing human-approval gate, approved head, PR binding, checks, audit and ticket transition still apply. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A queued row only exists after an authorized human enqueue. | The worker could merge without human intent. | Enqueue route is human-only; worker only selects `queued`. |
| A2 | One attempt per project per tick is enough to make progress. | A project with many queued rows drains slowly; the next tick continues. | Bound in `processDue`; manual drain remains. |
| A3 | `processNext` is safe outside an HTTP request. | Errors must not crash the process. | Every worker call is caught/logged; existing queue tests. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, auth, permissions, agent | n/a — no route, migration, credential or permission change | readiness gate |
| Config | new `MERGE_QUEUE_INTERVAL_SECONDS` (default 0/off) in `.env.example` and Compose | `index.js` |
| Backend service | `MergeQueueService.processDue` + due-project query | `mergeQueueService.test.js`, integration |
| Rollback | revert the change | git revert |

## Readiness gate (before implementation)

- [x] Scope is backend-only and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #354, merged `e7ab5ccc` | ☑ |
| Implementation completed | `d0135911`; review fix `a81be996` | ☑ |
| Verification results | `03` Results (mergeQueue 37/37; Jenkins PR-354 #6 SUCCESS; lint 0) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Retry/backoff for retryable failures (`MERGE_QUEUE_MAX_ATTEMPTS`, `next_attempt_at`) | fg-36 D14 | Reliability | `fg-82`: requeue a retryable failed entry until the cap instead of leaving it terminal; migration 076 + due filter | in progress (fg-82) |
| D2 | Stale-approval supersede | fg-36 D14 | Reliability | `fg-77`: a newer approval replaces a still-queued entry; both approvals stay in the phase history | done (#372) |
| D3 | Webhook-triggered drain | self | Operations | use the fg-63 merge event for immediacy; the interval remains the fallback | open |
| D4 | Worker scheduling/fairness metrics | self | Observability | record tick latency, selected/merged counts and starvation across projects | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default worker state | off / on | Off; the operator opts in with `MERGE_QUEUE_INTERVAL_SECONDS` | Default (no answer needed) |
| 2 | Projects per tick | 1 / 5 / all | 5 (oldest first), bounded | Default (no answer needed) |
