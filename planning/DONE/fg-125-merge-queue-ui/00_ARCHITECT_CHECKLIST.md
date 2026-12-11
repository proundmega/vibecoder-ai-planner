---
id: "fg-125"
title: "Merge Queue Panel and Force-Now Control"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-09"
updated: "2026-12-09"
pr: 484
branch: "feat/fg-125-merge-queue-ui"
depends_on: ["fg-118", "fg-121", "fg-122"]
---

# 00 — Merge Queue Panel and Force-Now Control (fg-125)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

The backend has listed the merge queue and forced a queued entry since fg-36c
and fg-118, and the force route is audited (fg-120) and rate-limited
(fg-121/fg-122). There is no merge-queue surface in the frontend, so an operator
cannot see the queue or use the force control without calling the API directly.
fg-118 D3 asks for the force control in that UI.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The project detail "Merge Queue" tab lists the project's merge queue entries (newest first) with status, ticket, head SHA, merge method, attempts, next attempt time and the last error; it has loading, empty, error-with-retry and manual refresh states, never shows the empty message alongside an error, and keeps loaded rows when a refresh fails. | Component tests mount the panel with a mocked API and assert rows, empty, error, retry, manual refresh and refresh-failure retention, and that the empty text is absent on a load error. |
| FR2 | A `queued` entry exposes a two-step "Force now" control that calls the existing force route and refreshes the list after every force; a `processed:false` body (`busy`/`empty`) and a merge-gate `error` body are reported as not-success; non-queued entries show no control; 403/404/409 and 429 responses surface the backend message (including the retry-after message). | Component tests cover confirm → POST → refresh, `processed:false` and gate-error bodies, hidden control for non-queued rows, and the 403/404/409/429 paths. |
| NFR1 | Frontend-only: no schema, route, validator or generated-client change; the existing list/force routes and their owner/super-admin authorization stay the boundary. | No backend diff; `npm run typecheck`, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The backend list route is the only source of truth; the UI can show entries to any project member who can open project detail and the API rejects the rest. | A member could see an error page instead of a hidden entry. | The panel surfaces the backend error and offers retry; the force route stays owner/super-admin only. |
| A2 | Only `queued` entries can be forced (fg-118/fg-36c contract). | A stale button appears after a merge starts. | The control is rendered only for `queued` and the panel refreshes after every force. |
| A3 | A two-step confirm is enough friction; no separate modal is needed. | An accidental force without confirmation. | The first click only arms the confirm; the POST happens on the second. |

## Change impact

Adds a `mergeQueue` API module and a `MergeQueuePanel` component, and wires a new
inline "Merge Queue" tab into `ProjectDetail.vue`. It reads
`GET /api/v1/git/:projectId/merge-queue` and posts to
`POST /api/v1/git/:projectId/merge-queue/:queueId/force`. No backend, schema,
permission or generated-client change.

Failure modes and security:

- The backend remains the authorization boundary: the force route is
  owner/super-admin and the rate limit is server-side. The UI only reflects
  errors.
- A failed force leaves the entry in place and shows the backend message; the
  panel never mutates local status optimistically.
- The panel does not run merges or poll; it only lists and forces, so no new
  background traffic or merge path is introduced.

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
| Plan + implementation | PR #484; feature `f47850f7`, review fix `93263921`; master merge `664946f9`; merge head `f94f0290` | ☑ |
| Verification results | `03` → Results (frontend 717/74; targeted 22; backend 2978; typecheck; lint 0 errors); Jenkins PR-484 #7 (`cf86725d`) SUCCESS; merged as `f94f0290` | ☑ |
| Merge | #484 merged `f94f0290`; `fg-118` D3 closed; fg-125 D1/D5 remain deferred; D2 done in fg-128 (#495, `40f42c45`); D3 done in fg-133 (#509, `17a6c53f`); D4 done in fg-127 (#493, `23219bc3`); D6 done in fg-126 (#488, `b8d6d059`) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Show the force rate-limit window/effective limit in the panel | fg-122 D1 | UX | follow-up; needs a config read route | open |
| D2 | Add a live per-entry cooldown countdown before the next force | fg-121 D2 | UX | done in `fg-128` | done (#495, `40f42c45`) |
| D3 | Surface `merge_queue.forced` events as a panel timeline | fg-120 D1 | UX | done in `fg-133` | done (#509, `17a6c53f`) |
| D4 | Filter the panel by status | self | UX | done in `fg-127` | done (#493, `23219bc3`) |
| D5 | Re-load the tab when the route project id changes | reviewer | UX | follow-up; `ProjectDetail` captures `projectId` once, pre-existing for Git/usage/memory | open |
| D6 | Correct the `MergeQueueForceResult.stale` type | reviewer | Types | done in `fg-126` | done (#488, `b8d6d059`) |

## Decisions needed from the user

*None; the panel uses the existing routes and keeps force authorization and
rate limiting on the backend.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
