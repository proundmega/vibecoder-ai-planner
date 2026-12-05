---
id: "fg-97"
title: "Webhook-Triggered Queue Reconcile"
status: in_review
priority: "P3"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 413
branch: "feat/fg-97-webhook-reconcile"
depends_on: ["fg-68", "fg-63"]
---

# 00 — Webhook-Triggered Queue Reconcile (fg-97)

> Light suite: one best-effort backend hook plus receiver tests; no API shape,
> DB migration, auth, permission or agent-boundary change.

## Why this ticket exists

`fg-68` reconciles stale merge-queue rows on a timer. A merged provider webhook
is earlier evidence that the provider finished, but today it only updates the
ticket state. This closes `fg-68` D4 by starting a project-scoped reconcile
after an applied merge, leaving the sweep as the fallback.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | After an applied `merged` delivery commits, start one project-scoped `reconcileStale({ projectId, limit: 5 })` call. | A merge delivery triggers the call with project `1`; the delivery is still `applied`. |
| FR2 | Non-merge deliveries do not trigger reconciliation. | An applied `open` delivery leaves `reconcileStale` uncalled. |
| NFR1 | Reconciliation is best-effort and off the transaction: a failure is logged and never changes the webhook response or the delivery outcome. | A rejected reconcile still returns `applied`, keeps the delivery `applied` and logs one warning. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `reconcileStale` only claims leased stale rows with `FOR UPDATE SKIP LOCKED`, so concurrent calls are safe. | Duplicate provider confirmation calls. | `MergeQueueService.reconcileStale` query. |
| A2 | Starting the call after commit is enough; the webhook should not await provider I/O. | Slower queue recovery if the call is dropped. | Fire-and-forget; the periodic sweep remains the fallback. |
| A3 | An immediate call only helps once the lease has expired; earlier merge webhooks still wait for the sweep. | Limited immediacy. | Documented in `fg-68` D4. |

## Change impact

`n/a` — backend-only best-effort hook; no API shape, DB schema, auth,
permission, migration, job or deployment change.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `479e75e1`, review tests `0d3ad70e` (#413, pending merge) | ☑ |
| Verification results | `03` → Results (backend 200/2847; frontend 72/692; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Run the post-merge reconcile on the worker/queue instead of an in-process fire-and-forget | self | Operations | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
