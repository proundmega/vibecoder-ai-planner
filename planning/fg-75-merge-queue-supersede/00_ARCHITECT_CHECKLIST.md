---
id: "fg-75"
title: "Supersede a Queued Merge on a Newer Head"
status: in_review
priority: "P1"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-03"
pr: 372
branch: "feat/fg-75-merge-queue-supersede"
depends_on: ["fg-36", "fg-73"]
---

# 00 — Supersede a Queued Merge on a Newer Head (fg-75)

> Light suite: a small single-layer service change with no API, DB, auth or
> agent-boundary change.

## Why this ticket exists

After a re-review, a ticket can carry a newer approved head while an older head
is still `queued`. `MergeQueueService.enqueue` refused that request as busy, so
the stale row had to fail with `MERGE_HEAD_MOVED` before the new head could be
queued. This ticket cancels the still-queued row when a newer approval arrives,
while never touching a merge already in progress (`fg-73` D2).

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A newer approval supersedes a still-queued entry for the same ticket. | Enqueueing a different head marks the queued row `cancelled` with `error_code = QUEUE_SUPERSEDED` and the new head in the message, inserts the new `queued` row, and returns it with `superseded` describing the cancelled row. The same head still returns the active row with `created: false`. |
| FR2 | A merge already in progress is never superseded. | When the active row is `merging` — or a claim wins the race between the read and the cancel — enqueue throws `MergeQueueBusyError`, leaves the row untouched and inserts nothing. |
| NFR1 | Supersede preserves history and every safety gate. | The cancelled row keeps its head, actor and `enqueued_at`; both approvals stay in the ticket phase history; only `queued` can be cancelled; the new entry still passes the pinned head, approval, checks, audit and ticket transition gates. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A queued row has not merged, so cancelling it is safe. | A cancelled row could hide a real merge. | Only `status = 'queued'` is updated; `merging` is refused; real-PG test. |
| A2 | Both approvals are already in `ticket_phases`. | The supersede would lose approval evidence. | Phase history is append-only; only the queue row changes. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Merge queue service | `enqueue` cancels a queued row for a different head | `MergeQueueService.js` |
| API/DB/auth | none — no route, migration, credential or permission change | readiness gate |
| Worker | Still selects only `queued`; a cancelled row is ignored | `dueProjects` |
| Rollback | revert the change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | this PR (#372) | ☐ |
| Implementation completed | `85b47ac4` | ☑ |
| Verification results | `03` Results (backend 2775; real PG 291, 1 skipped; frontend 681) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Dedicated audit event for a supersede (queue row plus ticket phase history cover it today) | self | Observability | follow-up | open |

## Decisions needed from the user

*None. The safe behavior — cancel only `queued`, never `merging` — follows
`fg-73` D2.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
