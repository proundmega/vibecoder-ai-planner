---
id: "fg-144"
title: "Persist Ticket Branch Metadata on Publish"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-17"
updated: "2026-12-30"
pr: 588
branch: "feat/fg-144-publish-branch-metadata"
depends_on: ["fg-33", "fg-140"]
---

# 00 — Persist Ticket Branch Metadata on Publish (fg-144)

> **Light suite.** Owns status, requirements, assumptions, change impact, gates,
> deferred scope and decisions. Design lives in `03` only when a step needs it.

## Why this ticket exists

During the live harness run, the worker published PR #25 and the ticket gained
`pr_url` and later `reviewed_sha`, but `tickets.branch_name` remained empty.
UI and future branch-aware checks expect branch metadata on the ticket, and
`harness_runs.branch` already contains the pushed branch.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | When a harness run finishes or is reconciled with publish evidence, the backend backfills `tickets.branch_name` from the run branch if the ticket field is blank, without overwriting an existing different branch. | Backend unit tests cover finish and reconcile with blank/existing branch, idempotent repeats and no branch on failed/no-publish runs. |
| FR2 | The backfill is scoped to the run's ticket and preserves existing PR/head evidence and status transitions; a foreign or missing run/ticket cannot update another ticket. | Service tests assert exact ticket predicate, no cross-ticket update, and existing `pr_url`/`reviewed_sha` untouched. |
| NFR1 | No migration or API response shape change; existing finish/reconcile/reaper contracts remain backward compatible. | Existing harness/fix-queue suites and new focused tests pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `harness_runs.branch` is populated for worker publish runs and matches the pushed PR head branch. | Another source (provider PR metadata or agent publish payload) is needed to recover branch. | Live PR #25 evidence and schema/agent tests. |
| A2 | `tickets.branch_name` is nullable and blank means unset; existing non-blank values are authoritative. | Overwrite policy would need conflict handling. | Ticket model/service tests. |

## Change impact

Single-layer backend service change only; no API, database migration, auth or
agent-boundary changes. It updates existing ticket metadata within the guarded
finish/reconcile transaction path.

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
| Plan merged | PR #584 merged as `48e2480f` | ☑ |
| Implementation merged | PR #588 (`7a972815`, includes `bbd998ae`; merged `677ad295`) | ☑ |
| Verification results | Backend `npm test` 239 suites / 3373 tests passed; real-PG `harnessRuns` 61 tests passed (including fix-run finish/reconcile blank/existing/no-evidence and done-ticket guard coverage) and `fixQueue`/`fixQueueRequirements` 28 tests passed; lint 0 errors; planning/claim checks clean | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Backfill branch names for historical published tickets with blank branch metadata | self | Maintenance | fg-144 follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
