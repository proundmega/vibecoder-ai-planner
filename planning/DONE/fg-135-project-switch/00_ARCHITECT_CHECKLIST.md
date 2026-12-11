---
id: "fg-135"
title: "Merge Queue Reload on Project Switch"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 514
branch: "feat/fg-135-project-switch"
depends_on: ["fg-125"]
---

# 00 — Merge Queue Reload on Project Switch (fg-135)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`ProjectDetail` captures `const projectId = route.params.id` once, and
`/projects/1` → `/projects/2` reuses the same component instance, so every tab
keeps showing project 1. The reviewer recorded this as fg-125 D5 for the merge
queue panel (Git/usage/memory share the pre-existing flaw). This slice makes the
panel follow its prop and pins the ProjectDetail wiring.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A `projectId` prop change resets the panel (rows, policy, filter, notices, cooldown, timeline) and reloads the queue, policy and timeline for the new project. | A component test sets the prop and asserts the three reads use the new id, the filter is back to `All`, and the new rows render. |
| FR2 | A queue read started for the previous project cannot write the new project's panel when it settles later. | The same test resolves the old read after the switch and asserts the new rows survive. |
| FR3 | A force started for the previous project that settles after the switch is ignored (no notice, no cooldown, no error). | A deferred-force test switches projects, resolves the force, and asserts no notice/cooldown/error. |
| FR4 | `ProjectDetail` passes the live route id, so the panel sees the switch at all. | A routing test pushes `/projects/1` → `/projects/2` on the Merge Queue tab and asserts the panel read uses `2`. |
| NFR1 | Frontend-only; the single-project path is unchanged and no API/backend/generated-client change is involved. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Vue Router reuses the `ProjectDetail` instance for a param-only change, so a watcher is required rather than a remount. | A `:key` remount would be needed. | The routing test navigates between two ids and asserts the new read. |
| A2 | Resetting the status filter on a project switch is preferable to carrying it across projects. | The user re-picks a filter. | FR1 asserts the select shows `All`. |
| A3 | Other tabs (Git/usage/memory) keep the pre-existing behaviour; this slice is queue-scoped. | A partial fix. | Noted as deferred D1 for the shared composables. |

## Change impact

Adds a `projectId` watcher and a reset helper in `MergeQueuePanel.vue`, a
project guard on the force continuation, and a live `currentProjectId` computed
in `ProjectDetail.vue` used by the panel. No API or backend change.

Failure modes and security:

- The switch clears rows before loading, so project A's entries can never sit
  under project B's heading; the sequence tokens drop any late project-A read.
- A force that settles after the switch cannot leave a notice, cooldown or error
  on project B; a switch during the force's post-result reloads is tracked as D3.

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
| Plan + implementation | PR #514; feature `e1e7764f`; merge head `817333ef` (on top of fg-51 `ad8a8fe0`) | ☑ |
| Verification results | `03` → Results (frontend 747/75; targeted 34 + 7; backend 3053 on the PR base; typecheck; lint 0 errors); Jenkins PR-514 #4 (`e18c0e08`) SUCCESS; merged-tree rerun backend 3056/212; merged as `817333ef` | ☑ |
| Merge | #514 merged `817333ef`; fg-125 D5 closed; fg-135 D1-D3 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Apply the same live-route-id fix to the Git, usage and memory tabs | self | UX | follow-up; their composables capture the id at setup | open |
| D2 | Key the tab subtree by project id so every tab remounts on a switch | self | Architecture | follow-up; a remount would also reset local component state | open |
| D3 | Re-check the project after the force's post-result reloads before applying the notice/error | reviewer | Robustness | follow-up; a switch during those reloads can still show project A's force notice/error on project B | open |

## Decisions needed from the user

*None; a prop watcher is the smallest fix that keeps the router instance reused.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
