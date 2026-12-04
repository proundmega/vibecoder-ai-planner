---
id: "fg-84"
title: "Merge-Queue Reconciliation Event"
status: in_review
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 390
branch: "feat/fg-83-reconcile-event"
depends_on: ["fg-68"]
---

# 00 — Merge-Queue Reconciliation Event (fg-84)

> Light suite: one backend service plus the harness event contract; no API,
> DB migration, auth, permission or agent-boundary change.

## Why this ticket exists

`fg-68` confirms an expired merge-queue attempt with the provider, but the
outcome is only visible in the service summary/logs. Operators cannot alert on
or audit a reconciled merge without scraping logs. This ticket emits one
`merge_queue.reconciled` event per processed row with the outcome
(`fg-68` D2).

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | For every stale row reconciled, emit exactly one project-scoped `merge_queue.reconciled` event with the queue id, ticket, provider, PR, head, outcome and error code. | A merged row emits one event with `outcome: merged`; a provider-confirmed non-merge emits `outcome: failed` and its `errorCode`; a provider read failure emits `outcome: error`. No stale rows produce no event. |
| FR2 | Event emission is best-effort: a throw from the event service is logged and never changes the reconciliation summary or propagates. | With a rejecting event service, `reconcileStale` still resolves with the same merged/failed/error counts. |
| NFR1 | The event type is registered as known, has no run id, and its payload excludes raw provider/error text. | `HarnessEventService.isKnownType('merge_queue.reconciled')` is true; the payload carries `errorCode`/boolean `warning`, not an arbitrary `error` string. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The harness event store accepts a project-scoped event without a run. | The event needs a synthetic run or a different sink. | `HarnessEventService.emit` already emits project-scoped events; tested here. |
| A2 | One event per row is enough; the summary remains the batching contract. | A sweep-level event would be needed for aggregate dashboards. | Per-row payload includes the queue id and outcome; the summary is unchanged. |

## Change impact

`n/a` — backend observability only. No API, DB schema, auth, permissions,
migration, job or deployment-shape change; the existing sweep/reconcile paths
own the call.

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
| Implementation completed | `e254f42d`, integration `7deae611`, review fix `0d5fb274` (#390, pending merge) | ☑ |
| Verification results | `03` → Results (backend 199/2814; real-PG mergeQueue 16/16; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Surface reconcile outcomes in the harness observability timeline/dashboard | self | Observability | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
