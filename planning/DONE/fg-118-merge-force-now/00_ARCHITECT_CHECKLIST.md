---
id: "fg-118"
title: "Force Now for a Queued Merge Backoff"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-06"
updated: "2026-12-06"
pr: 461
branch: "feat/fg-118-merge-force-now"
depends_on: ["fg-82"]
---

# 00 — Force Now for a Queued Merge Backoff (fg-118)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-82` requeues a retryable merge failure with exponential backoff. While a row
is waiting, an operator has no way to say “retry it now” without waiting for the
window or manually editing the database. `fg-82` D3 asks for a manual bypass.
This ticket adds a human-only endpoint that clears one queued entry's backoff
and processes that specific entry through the normal merge gate.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `POST /api/v1/git/:projectId/merge-queue/:queueId/force` is human owner/super-admin only and requires `TICKET_STATUS_CHANGE`. It clears only the target row's `next_attempt_at` when the row is `queued`; an unknown id is 404 and a non-queued row is `MERGE_BLOCKED` with its state. | Route tests cover 200 and non-owner 403; service tests cover unknown and non-queued rows. |
| FR2 | After clearing the backoff it processes that specific entry, not merely the oldest due row, and returns the normal process result. Other queued entries and their backoff are untouched. | Service test asserts the target id is passed into `processNext`; a `claimNext` test asserts `AND id = $2::uuid` and the target parameters. |
| NFR1 | No schema, migration, env or hand-written frontend change; the route is documented in the OpenAPI spec and the generated client is refreshed. The normal claim/due/worker/reconcile paths and every merge gate (head pin, checks, approval, audit) still run; forcing only opens the window. | The existing merge-queue suite passes; the force path calls the normal `processNext`; the generated-artifact check passes. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Forcing should bypass only the backoff, not the merge gates. | A force could merge an unapproved or moved head. | `forceNow` calls `processNext`, which re-checks the head, checks and approval. |
| A2 | A race with another worker is acceptable. | The force may return busy/empty while another merge runs. | The subsequent claim is still serialized by the advisory lock and `FOR UPDATE SKIP LOCKED`. |
| A3 | A terminal (`failed`/`merged`) row should not be force-processed. | An operator could expect a failed row to retry. | The update matches `status = 'queued'`; other states return `MERGE_BLOCKED`. |
| A4 | A forced retry consumes one normal attempt because it still goes through `claimNext`; the force only clears the backoff and does not reset `attempts`. | An entry near `MERGE_QUEUE_MAX_ATTEMPTS` may fail terminally after a force. | Intentional accelerated retry; the clear SQL does not touch `attempts`, and the existing claim test asserts the increment. |

## Change impact

`MergeQueueService.forceNow`, the optional `queueId` on `claimNext`/`processNext`,
one controller method, one route with its OpenAPI annotation, the regenerated
spec/client artifacts, and tests. No database schema, env or hand-written
frontend behaviour change; the generated client simply exposes the new route.

A forced entry is an accelerated retry: it clears the backoff but does not
reset `attempts`; `claimNext` increments it, so the normal attempt cap still
applies.

Failure modes and security:

- Only a human project owner or super admin can call it; an agent or other user
  is rejected before the service runs.
- Unknown ids and non-queued rows are rejected; a forced row still passes the
  pinned-head, checks, approval and audit gates.
- A concurrent claim can win the row; the force returns the normal busy/empty
  result rather than merging twice.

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
| Plan merged | #461 (plan and implementation together), merged `74f601a9` | ☑ |
| Implementation completed | `0c92fd61` (feature commit; final head `bccfc2bc`) | ☑ |
| Verification results | `03` → Results (backend 203/2920; targeted 142; generated API current; frontend typecheck; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Emit an audit/event entry for a manual force | self | Observability | done in `fg-120` | done (#467, `604ad6d2`) |
| D2 | Rate-limit repeated force calls | self | Operations | done in `fg-121` | done (#470, `3a79b5f9`) |
| D3 | Expose a “Force now” control in the merge-queue UI | self | UX | in progress in `fg-125` | in progress (fg-125) |

## Decisions needed from the user

*None; forcing opens the backoff window, consumes one normal attempt, and still
runs every merge gate.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
