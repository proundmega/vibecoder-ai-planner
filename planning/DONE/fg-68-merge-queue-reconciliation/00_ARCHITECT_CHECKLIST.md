---
id: "fg-68"
title: "Reconcile an Expired Merge-Queue Attempt"
status: done
priority: "P1"
effort: "Small"
scope: "Backend"
created: "2026-12-02"
updated: "2026-12-02"
pr: 343
branch: "feat/fg-68-merge-queue-reconcile"
depends_on: ["fg-36", "fg-67"]
---

# 00 — Reconcile an Expired Merge-Queue Attempt (fg-68)

> Lightweight suite: a small backend follow-up with no API/DB migration,
> auth/permission, or agent-boundary change. Use the full templates when any of
> those apply.

## Why this ticket exists

fg-36c fails an expired `merging` row as `MERGE_TIMEOUT` before it knows
whether the provider actually merged (fg-36 D12). A crash or DB failure after
the provider merge but before `markMerged` therefore turns a real merge into a
failed row, and the next queue attempt has no record of the merge. fg-68
confirms the provider state first: a real merge is recorded, an unmerged attempt
fails, and an unreadable provider is retried.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | An expired `merging` row whose pinned head merged is recorded as `merged`. | The row gets `status='merged'`, the provider merge SHA, `merged_at`, and post-merge verification starts. If the ticket is still `human_approval`, `MergeService.merge` finalizes the ticket/audit/phase first; an already-`done` ticket is not merged again. |
| FR2 | An expired attempt that did not merge is failed without losing evidence. | A moved head fails with `MERGE_HEAD_MOVED`; the same head reported open/closed fails with `MERGE_TIMEOUT`; the error message says the provider was checked. |
| FR3 | A provider read failure leaves the row for a later sweep. | The row stays `merging` with a refreshed lease, the sweep counts an error, and the next sweep can retry. |
| NFR1 | Reconciliation is bounded, serialized and idempotent. | Expired rows are claimed with `FOR UPDATE SKIP LOCKED` and a refreshed `updated_at`; the batch is capped; two concurrent reconcilers or a racing `claimNext` cannot double-finalize or double-start verification. |
| NFR2 | Queue processing cannot bypass reconciliation. | `claimNext` no longer fails expired rows blindly; `processNext` reconciles the project's expired row before claiming, and the background sweep covers idle projects. `MERGE_VERIFY_INTERVAL_SECONDS=0` disables the background sweep only. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The provider review read (`merged`/`state`/`mergeCommitSha`) is authoritative for the pinned PR. | The reconciler cannot distinguish a real merge; it leaves the row for an operator. | Provider tests; GitHub/GitLab merged reviews. |
| A2 | Re-running `MergeService.merge` on an already-merged review is the supported finalization path. | The ticket stays in `human_approval` and only the queue row is recorded. | `MergeService` already-merged branch and its tests. |
| A3 | The lease is the ownership boundary; an expired row may be reclaimed. | A very slow provider call could be reclaimed after the lease. | `MERGE_QUEUE_LEASE_SECONDS` default 900s; operator tuning. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, auth, permissions, agent | n/a — no route, migration, credential or permission change | readiness gate |
| Backend services | `MergeQueueService.reconcileStale`, `claimNext`, `processNext`; the existing sweep tick | `mergeQueueService.test.js`, integration |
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
| Plan merged | #343, merged `a582c558` | ☑ |
| Implementation completed | `6f9b7ec0` (reviewed at `23b072ec`) | ☑ |
| Verification results | `03` Results (backend 2685; real PG 274, 1 skipped; frontend 636) | ☑ |
| Suite closed | #343, merged `a582c558`; D12 closed; D1–D4 remain deferred | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Reconcile a merged review whose ticket is not `human_approval` | self | Product | needs an approval/phase policy; record the queue row and warn for now | open |
| D2 | Reconcile audit/metrics event | self | Observability | emit a `merge_queue.reconciled` event with the outcome | open |
| D3 | Automatic re-enqueue after a moved head | self | UX | keep the explicit request; the caller enqueues the new head | open |
| D4 | Webhook-driven queue reconciliation | self | Operations | use the fg-63 merged event for immediacy; this sweep stays the fallback | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Expired row that did not merge | fail / requeue automatically | Fail with `MERGE_TIMEOUT`; a new request re-enqueues | Default (no answer needed) |
| 2 | Merged row whose ticket is not approved | record row only / force done | Record the row and warn; D1 tracks the ticket policy | Default (no answer needed) |
