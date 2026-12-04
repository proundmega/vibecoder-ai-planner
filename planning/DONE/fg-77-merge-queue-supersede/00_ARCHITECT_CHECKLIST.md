---
id: "fg-77"
title: "Supersede a Queued Merge on a Newer Head"
status: done
priority: "P1"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 372
branch: "feat/fg-75-merge-queue-supersede"
depends_on: ["fg-36", "fg-73"]
---

# 00 — Supersede a Queued Merge on a Newer Head (fg-77)

> Light suite: one service/response change with no migration, auth or
> agent-boundary change. Renumbered from fg-75 because #370 took that ID; the
> branch keeps its original name.

## Why this ticket exists

After a re-review, a ticket can carry a newer approved head while an older head
is still `queued`. `MergeQueueService.enqueue` refused that request as busy, so
the stale row had to fail with `MERGE_HEAD_MOVED` before the new head could be
queued. This ticket replaces the still-queued row only when the new head is
actually approved, in one transaction, and reports the replaced row to the
caller (`fg-73` D2).

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A newer **approved** head supersedes a still-queued entry for the same ticket. | Enqueueing a different head marks the queued row `cancelled` with `error_code = QUEUE_SUPERSEDED` and the new head in the message, inserts the new `queued` row, and returns `superseded` (head, actor, enqueue time). `request` propagates it, and the merge route returns it on both `200` and `202` (or `null`). The same head still returns the active row with `created: false`. |
| FR2 | A merge already in progress is never superseded. | When the active row is `merging` — re-read under the ticket lock — enqueue throws `MergeQueueBusyError` and inserts nothing. A claimed row is never cancelled. |
| NFR1 | Supersede is gated, atomic and keeps every safety control. | A ticket outside `human_approval`, a `reviewed_sha` that is not the new head, or a non-mergeable review returns `409`/`409`/`409` and leaves the queued row untouched. The cancel and insert run in one transaction, so an insert failure restores the queued row. Both approval rows stay in `ticket_phases`, the cancelled row keeps its evidence, and the replacement is processed through `processNext`/`MergeService` with the pinned new head. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Only the currently approved head may replace a queued entry. | A stray request could destroy a valid queued merge. | `human_approval` + `reviewed_sha` are checked under the ticket lock; unit + real PG. |
| A2 | Both approvals are already in `ticket_phases`. | The supersede would lose approval evidence. | Phase history is append-only; real PG asserts both rows survive. |
| A3 | A rollback restores the cancelled row when the insert fails. | The ticket would be left with no queued merge. | Real-PG FK failure after the cancel; the old row stays `queued`. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Merge queue service | Gated, transactional supersede; `superseded` in `enqueue`/`request` | `MergeQueueService.js` |
| API | Additive optional `superseded` on the merge response; spec + generated client | `gitController.js`, `api/git.js`, `openapi-generated.json`, `GitService.ts` |
| DB/auth/permissions/agent | none — no migration, route, credential or permission change | readiness gate |
| Worker | Still selects only `queued`; a cancelled row is ignored | `dueProjects` |
| Rollback | revert the change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database, auth, migration or agent-boundary change is involved; the
      response only gains an optional field.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #372, merged `35a8bdd6` | ☑ |
| Implementation completed | `85b47ac4`; review fixes `f9e22e82`, `671f0611`, `3a146e66`; merged `35a8bdd6` | ☑ |
| Verification results | `03` Results (backend 2796; real PG 294, 1 skipped; frontend 681) | ☑ |
| Suite closed | #372, merged `35a8bdd6`; `fg-73` D2 closed; D1 done (fg-87 #396, `256894d5`) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Dedicated audit event for a supersede (queue row plus ticket phase history cover it today) | self | Observability | fg-87 | done (fg-87 #396, `256894d5`) |

## Decisions needed from the user

*None. The safe behavior — supersede only an approved `queued` row, in one
transaction — follows `fg-73` D2.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
