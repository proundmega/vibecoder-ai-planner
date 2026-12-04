---
id: "fg-87"
title: "Merge-Queue Supersede Event"
status: in_review
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 396
branch: "feat/fg-86-supersede-event"
depends_on: ["fg-77"]
---

# 00 — Merge-Queue Supersede Event (fg-87)

> Light suite: one backend service plus the harness event contract; no API,
> DB migration, auth, permission or agent-boundary change.

## Why this ticket exists

`fg-77` cancels a still-queued entry when a newer approved head arrives, but the
only evidence is the cancelled queue row and ticket phase history. Operators
cannot alert on or audit supersedes directly. This ticket emits one
`merge_queue.superseded` event with both heads and the actor (`fg-77` D1).

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A successful supersede emits exactly one project-scoped `merge_queue.superseded` event with the ticket, provider, PR, old/new queue ids, old/new head and actor. | The supersede result still contains `superseded`; one event is emitted with both ids/heads and `actorId`. |
| FR2 | Emission is best-effort: a throw from the event service is logged and never changes the enqueue result or propagates. | With a rejecting event service, the request still returns the new entry and `superseded`. |
| NFR1 | The type is registered as known, has no run id, and no event is emitted when no row is superseded. | `isKnownType` is true; same-head/no-active requests emit none; the payload has no raw error text. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The new queue row and cancelled row are enough context; no phase-history copy is needed. | Operators need a separate approval record. | The ticket phase history remains the approval record. |
| A2 | One event per supersede is enough; retries return the existing active row and emit none. | A retry would need dedupe. | Same-head retries return `superseded: null`. |

## Change impact

`n/a` — backend observability only. No API, DB schema, auth, permissions,
migration, job or deployment-shape change.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `b9684aa1`, review tests `53f369bd` (#396, pending merge) | ☑ |
| Verification results | `03` → Results (backend 199/2825; real-PG mergeQueue 16/16; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Surface supersede events in the observability timeline/dashboard | self | Observability | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
