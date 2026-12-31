---
id: "fg-173"
title: "Multi-Agent Work Operations UI"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 654
branch: "feat/fg-173-multi-agent-ui"
depends_on: ["fg-40"]
---

# 00 — Multi-Agent Work Operations UI (fg-173)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

`fg-40` added the default-off multi-agent orchestration backend (plans, tasks,
validated handoffs, human approvals and integration evidence), but explicitly
deferred task-graph/operations UI to its `D3`. Operators currently need raw API
or database access to inspect a ticket's plan, task DAG state, handoffs,
findings, integration head/PR/verification evidence and approval history, and
there is no bounded read route for approval history. This ticket adds a
bounded read-and-approve operations surface on the ticket and project views
plus the minimal additive approval-read contract needed for safe display.

## Relationships

- **`fg-40`:** owns orchestration storage, scheduler, integration, default-off
  flag and all approval/review/merge/autonomy gates. `fg-173` only adds a
  bounded read endpoint and read/approve UI; it never bypasses backend gates,
  writes plans/tasks or changes agent behavior. `fg-40` D3's interactive graph
  editor remains deferred in `D1` below.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | pending | ☐ |
| Implementation completed | PR #654 (`988521d1`) | ☑ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Interactive task-graph visualization canvas and plan editor (create/revise/cancel in UI) beyond bounded read/status and approval actions | fg-40 D3 | UX | follow-up suite | open |
| D2 | Live polling/websocket updates and historical work analytics dashboards | self | UX | follow-up suite | open |
| D3 | Cross-ticket/project aggregate approval queue across all plans (project view lists plans and links to ticket panels) | self | UX | follow-up suite | open |
| D4 | UI actions for task claim/retry and integration trigger (kept as operator API actions in this read-and-approve slice) | self | UX | follow-up suite | open |
| D5 | Approver/user display-name lookup for historical approval rows (rows show actor id and the current actor context) | self | UX | follow-up suite | open |

## Decisions needed from the user

*No decisions require user input; the bounded read-and-approve surface follows
the existing fg-40 APIs, default-off flag and human project-membership model.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
