---
id: "fg-120"
title: "Audit a Manual Merge-Queue Force"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-07"
updated: "2026-12-07"
pr: 467
branch: "feat/fg-120-force-now-audit"
depends_on: ["fg-118"]
---

# 00 — Audit a Manual Merge-Queue Force (fg-120)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-118 added a human-only force that clears one queued entry's retry backoff.
The merge itself is auditable through `audit.merge`, but the bypass itself is
not recorded: a force that is cleared and then blocked, or that runs and fails,
leaves no evidence of who opened the window. fg-118 D1 asks for an audit/event
entry for the manual action.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A successful force appends one `merge_queue.forced` event scoped to the queue's project and ticket, recording the queue id, provider, PR number, head SHA, attempt count and the human actor. | Service test asserts one `events.emit` call with the type, scope and payload; a route test asserts the authenticated user id reaches `forceNow`. |
| FR2 | The event is best-effort: a failed append is logged and does not change the force result, and a rejected force (unknown or non-queued) appends nothing. | Service tests cover a rejecting event store and both rejection paths. |
| NFR1 | No schema, migration, route or API-contract change; the event type is registered as known and the retry/claim/merge behavior is unchanged. | Existing merge-queue suite and the harness event known-type test pass; no OpenAPI or generated-client change. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The row still carries the ticket, provider, PR and head SHA after the backoff clear. | The event would have a partial payload. | The clear `UPDATE ... RETURNING` includes those columns; the service test asserts the payload. |
| A2 | A force that is rejected changes no state, so it needs no event. | Rejected attempts would be invisible; operators can still see the 404/409 in logs. | Unknown/non-queued tests assert no `emit` call. |
| A3 | Best-effort is acceptable for this observability signal, matching fg-68/fg-77 events. | A missing event on a transient DB error would weaken the audit. | The force result is unchanged when `emit` rejects; the queue row remains authoritative. |

## Change impact

`MergeQueueService.forceNow` emits one best-effort `merge_queue.forced` event
after clearing the target backoff and before processing it, and accepts the
caller `actorId`. The controller passes the authenticated user id. The harness
event allowlist gains the new type so filters and known-type checks see it.

Failure modes and security:

- Only a human project owner or super admin reaches the service; the event
  records that actor but grants no authority.
- A failed append is logged and does not fail the force or merge gate.
- Unknown and non-queued rows are rejected before the emit, so the audit cannot
  claim a bypass that did not happen.
- No credentials, tokens or payloads are added; the event stores only queue
  metadata already present on the row.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #467 implementation `3229153d`, review fix `64d871c7`; merge head `604ad6d2` | ☑ |
| Verification results | `03` → Results (backend full 2954; targeted 162; lint 0 errors); Jenkins PR-467 #6 (`afbf856a`) SUCCESS; merged as `604ad6d2` | ☑ |
| Suite closed | #467 merged `604ad6d2`; `fg-118` D1 closed; fg-120 D1/D2 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Surface force events in the merge-queue UI timeline | self | UX | follow-up; the API already exposes project harness events | open |
| D2 | Rate-limit repeated force calls (fg-118 D2) | fg-118 | Operations | in review in `fg-121` | in review (fg-121) |

## Decisions needed from the user

*None; the event is additive, the force still runs every merge gate, and the
forced action is attributed to the authenticated human caller.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
