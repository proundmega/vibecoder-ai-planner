---
id: "fg-94"
title: "Correlate Merge-Queue Audits With the Queue Entry"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 409
branch: "feat/fg-94-merge-queue-audit"
depends_on: ["fg-36", "fg-41"]
---

# 00 — Correlate Merge-Queue Audits With the Queue Entry (fg-94)

> Light suite: one audit-payload field plus regression evidence.

## Why this ticket exists

`fg-36` D4 and `fg-41` D5 ask for a complete merge and rollback audit trail.
`MergeService` already writes `audit.merge`, the rollback service writes
`audit.rollback`, and the queue emits `merge_queue.reconciled` /
`merge_queue.superseded`. A queued merge, however, produced an `audit.merge`
row that did not identify the `merge_queue` row, so an operator could not
correlate the immutable audit record with the queue attempt, its actor or its
pinned head. This ticket adds that link and verifies the rollback producer.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The merge `audit.merge` row for a queued merge includes the queue entry id, actor, PR/head and merge commit. The post-merge verification row shares the queue id and merge commit and carries the verification evidence; it does not repeat the PR/head. A direct merge records `mergeQueueId: null`. | Unit: `MergeService` passes `mergeQueueId` into `recordMerge` and the payload; the direct-merge assertion records `null`; `PostMergeVerificationService` puts the queue id in the verification payload; `MergeQueueService` passes the claimed entry id on both the normal and reconciled paths. Integration: exactly one merge row (scoped by `prNumber`) has the queue id, actor, PR/head and merge commit; the verification payload unit test covers the second row. |
| FR2 | A rollback records one deduped `audit.rollback` event with the incident and merge/revert evidence. | Existing `HarnessAuditService` and rollback tests still pass; the audit type is produced by the rollback service. |
| NFR1 | Audit remains best-effort and correlated to the existing event store; no schema, API, frontend or auth change, and a failed audit append still returns the successful merge/rollback with a warning. | The merge audit-failure test still returns `merged: true` / `warning` after three attempts; the rollback audit-failure test still returns `rollbackRequested: true` / `warning`; all existing merge, queue and rollback tests pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The queue row is authoritative for attempt history; the audit only needs a correlation id. | Failure/retry history would still require reading `merge_queue`. | The queue row retains status, attempts and error code; a dedicated failure audit is deferred (D1). |
| A2 | A queue UUID in the payload is safe to expose to the project audit view. | The id would leak another project's data. | `audit.merge` is already project-scoped and the queue id is opaque. |
| A3 | Adding an optional service argument is backward compatible. | A direct merge caller could break. | The argument defaults to `null`; direct-merge tests pass unchanged. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Merge service | optional `mergeQueueId` argument and audit payload field | `MergeService.js` |
| Merge queue | passes the claimed/reconciled entry id to the merge gate | `MergeQueueService.js` |
| DB/API/auth/frontend | none | readiness gate |
| Post-merge verification | the verification `audit.merge` payload also carries the queue id | `PostMergeVerificationService.js` |
| Rollback | no production change; producer and audit-failure path verified | `HarnessAuditService.js`, rollback tests |
| Rollback plan | revert the optional field and the three call sites (merge, queue, verification) | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database, API, auth, migration, frontend or agent-boundary change is involved.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #409, merged `99df1f21` | ☑ |
| Implementation completed | `367d1db8`; review fix `0ee0b4f1`; merge head `4c1d175c` | ☑ |
| Verification results | `03` Results (backend 2837 after the fg-92/fg-93 merges; targeted 136; integration queue 17; lint 0 errors); Jenkins PR-409 #6 and #7 SUCCESS (final head `4c1d175c`) | ☑ |
| Suite closed | #409, merged `99df1f21`; `fg-36` D4 and `fg-41` D5 closed; D1 remains deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Emit dedicated audit events for a queue terminal failure or retry instead of relying on the `merge_queue` row | self | Observability | follow-up | open |

## Decisions needed from the user

*None. The existing merge/rollback audit types are reused; the queue id is an
additive correlation field.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
