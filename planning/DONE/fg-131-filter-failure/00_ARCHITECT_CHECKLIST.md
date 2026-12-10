---
id: "fg-131"
title: "Merge Queue Filter Failure Revert"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 504
branch: "feat/fg-131-filter-failure"
depends_on: ["fg-127"]
---

# 00 — Merge Queue Filter Failure Revert (fg-131)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-127 added the status filter, and the reviewer opened fg-127 D3: when the
filtered read fails, `load()` only sets the error, so the table keeps the
previous filter's rows while the select shows the new value. The rows claim to
be a `failed` list but are the old `all` list. This slice reverts the selection
to the filter that actually produced the visible rows.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A failed filtered read reverts the status selection to the filter that produced the visible rows, keeps those rows, and shows the error. A failed read for the already-applied filter (refresh) leaves the selection and rows unchanged. | Component tests reject the filtered read, then assert the select value, the row count and the error banner; a failed refresh asserts no change beyond the error. |
| NFR1 | Frontend-only; the successful read path and the force flow are unchanged, and no API/backend/generated-client change is involved. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The select is disabled while `loading`, so the selection cannot change during a read and a plain revert is safe. | A programmatic change could be clobbered. | The revert only runs when the selection still equals the failed request's filter. |
| A2 | Keeping the last successful rows is better UX than clearing the table, because the error banner already explains the failed read. | The panel shows fewer rows than a clear would. | The test pins the row count after the revert. |
| A3 | The empty-state message is driven by `!error`, so a failed read never renders "No merge queue entries." | A misleading empty state. | Existing template branch is unchanged; the failure test asserts the error instead. |

## Change impact

Tracks the filter that produced the current rows (`appliedFilter`) in
`MergeQueuePanel.vue` and restores it when a filtered read rejects. No
production behavior change on success.

Failure modes and security:

- The revert keeps the selection and the rows consistent; a stale error can no
  longer sit above rows from another filter.
- The backend is untouched; this is a display-consistency fix only.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or API-contract change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #504; feature `74661a67`; merge head `783893fa` | ☑ |
| Verification results | `03` → Results (frontend 728/74; targeted 22; backend 3025; typecheck; lint 0 errors); Jenkins PR-504 #3 (`e5026e8a`) SUCCESS; merged as `783893fa` | ☑ |
| Merge | #504 merged `783893fa`; fg-127 D3 closed; fg-131 D1-D2 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Ignore out-of-order list responses with a request sequence token | self | Robustness | follow-up; the select/refresh are enabled during an in-flight force, so a filter change plus the force's post-result load can overlap | open |
| D2 | Announce the reverted filter to assistive tech | self | Accessibility | follow-up; the select change is silent today | open |

## Decisions needed from the user

*None; the revert is the smaller of the two options the deferred register allowed.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
