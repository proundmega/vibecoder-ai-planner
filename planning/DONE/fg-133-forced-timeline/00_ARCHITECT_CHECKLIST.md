---
id: "fg-133"
title: "Merge Queue Forced-Event Timeline"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 509
branch: "feat/fg-133-forced-timeline"
depends_on: ["fg-120", "fg-125"]
---

# 00 — Merge Queue Forced-Event Timeline (fg-133)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-120 records a `merge_queue.forced` harness event on every human force, and
the events API (`GET /harness/projects/:projectId/events?type=...`) plus the
unused `getHarnessProjectEvents` client wrapper already exist. The merge-queue
panel does not surface them, so an operator cannot see who forced what or when.
fg-125 D3 asks for that timeline.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The panel lists the project's recent `merge_queue.forced` events newest first, with time, ticket, PR (and provider), head sha, actor and attempts, fetched with the type filter and a bounded limit. | A component test mocks two events, asserts the rendered fields and that the wrapper was called with `type: merge_queue.forced` and a limit. |
| FR2 | The timeline is informational: a failed read is silent (no error banner), the queue still renders, and an empty result hides the section. | Component tests reject the timeline read and return `[]`, then assert no error, the rows still render, and the heading is absent. |
| FR3 | The timeline reloads after a successful force and on Refresh. | A component test forces an entry and asserts a second timeline read plus the new event row. |
| NFR1 | Frontend-only; no backend, route or generated-client change. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The events route accepts `TICKET_READ`, which merge-queue viewers already hold; a denied read is swallowed by FR2. | The timeline stays hidden for some viewers. | The failure test covers the 403 shape. |
| A2 | `payload` is an untyped object, so fields are read defensively (string/number checks, empty fallbacks). | A render crash on a malformed event. | A test event with a partial payload still renders. |
| A3 | The API returns newest first (`event_timestamp DESC`), so no client-side sort is needed. | Wrong order. | The test asserts the mocked order is preserved. |

## Change impact

Adds a `forcedEvents` read (type-filtered, limit 10), a computed row view model
and a "Recent forced merges" section to `MergeQueuePanel.vue`. Loaded on mount,
on Refresh and after a force. No API or backend change.

Failure modes and security:

- The read is best-effort: it never sets the queue error, so a failure cannot
  hide the queue.
- Only project events are requested; the actor id is shown as a plain id, and no
  payload field is rendered as HTML.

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
| Plan + implementation | PR #509; feature `441f2514`; merge head `17a6c53f` | ☑ |
| Verification results | `03` → Results (frontend 735/74; targeted 29; backend 3049; typecheck; lint 0 errors); Jenkins PR-509 #3 (`d567d58c`) SUCCESS; merged as `17a6c53f` | ☑ |
| Merge | #509 merged `17a6c53f`; fg-125 D3 closed; fg-133 D1-D4 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Link each timeline row to its ticket and PR | self | UX | follow-up; the panel has no router link today | open |
| D2 | Page the timeline instead of a fixed limit of 10 | self | UX | follow-up; the events route already supports `offset` | open |
| D3 | Show the actor's display name instead of the raw id | self | UX | follow-up; needs a users lookup | open |
| D4 | Assert the timeline reload on Refresh explicitly | reviewer | Testing | follow-up; `refresh()` includes `loadForced`, but the existing refresh test does not assert the timeline read | open |

## Decisions needed from the user

*None; the section is read-only and hidden when there is nothing to show.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
