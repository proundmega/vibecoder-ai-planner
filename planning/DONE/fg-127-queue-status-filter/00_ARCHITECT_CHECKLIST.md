---
id: "fg-127"
title: "Merge Queue Status Filter"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 493
branch: "feat/fg-127-queue-status-filter"
depends_on: ["fg-125"]
---

# 00 — Merge Queue Status Filter (fg-127)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

The merge-queue panel lists every entry, but the backend list route already
accepts `status`. Operators looking for failed or queued entries have to scan
the whole table. fg-125 D4 asks for a status filter; this slice closes it
without backend changes.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The panel offers a status filter (All, queued, merging, merged, failed, cancelled); selecting a value reloads the list through the existing `status` query; All omits it; Refresh keeps the current filter. | Component tests assert the default request omits `status`, a selection sends `{ status }`, and clearing it omits `status` again. |
| NFR1 | Frontend-only; no schema, route, validator, generated-client or backend change; the list route stays the source of truth. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The list route's `status` values are exactly `queued`, `merging`, `merged`, `failed`, `cancelled`. | An unknown value would 400. | The options mirror `mergeQueueQuerySchema`; the component tests use a valid value. |
| A2 | Filtering is server-side; the panel does not filter the loaded array. | Stale rows would survive a filter change. | `load()` re-reads with the query on every change. |
| A3 | The filter resets on mount (All) and is not persisted. | A deep link cannot pre-filter. | No route/query coupling; out of scope. |

## Change impact

Adds a `statusFilter` ref and a select to `MergeQueuePanel.vue`; `load()` passes
the query to the existing wrapper. No API, backend or routing change.

Failure modes and security:

- A failed filtered read uses the existing error/retry state; the filter value
  is kept so Retry repeats the same query.
- The filter only narrows the authorized list; it cannot reveal entries the
  list route would not return.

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
| Plan + implementation | PR #493; feature `333df60c`; merge head `23219bc3` | ☑ |
| Verification results | `03` → Results (frontend 722/74; targeted 27; backend 2987; typecheck; lint 0 errors); Jenkins PR-493 #3 (`3958daab`) SUCCESS; merged as `23219bc3` | ☑ |
| Merge | #493 merged `23219bc3`; fg-125 D4 closed; fg-127 D1-D3 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Persist the filter in the URL query | self | UX | follow-up; no route coupling today | open |
| D2 | Show per-status counts in the filter | self | UX | follow-up; needs an aggregate read | open |
| D3 | Clear or revert the table when a filtered read fails | reviewer | UX | follow-up; a failed filter change currently keeps the previous filter's rows under the new selection | open |

## Decisions needed from the user

*None; the filter maps 1:1 to the existing list query.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
