---
id: "fg-153"
title: "Portfolio Mission Control and Unified Action Inbox"
status: in_review
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-18"
updated: "2026-12-18"
pr: 603
branch: "feat/fg-153-portfolio-mission-control"
depends_on: ["fg-45", "fg-51", "fg-139", "fg-140", "fg-151", "fg-152"]
---

# 00 — Portfolio Mission Control and Unified Action Inbox (fg-153)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The system already supports multiple projects, tickets, queues, approvals and
questions, but operating many projects in parallel means checking many tabs
and terminals. `Dashboard.vue` is mostly a project list and usage table,
`ApprovalsQueue.vue` and `QuestionInbox.vue` are separate surfaces, and there
is no single permission-scoped view of project health, stalled work and human
actions. This suite adds the portfolio operating surface.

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
| Plan merged | PR #602 merged as `359ed90d` | ☑ |
| Implementation completed | PR #603 (`e1787b55`, `987b2480`) | ☐ |
| Verification results | `bash scripts/verify-local.sh` passed: backend 246 suites / 3439 tests with coverage; frontend 85 files / 818 tests with coverage; lint/typecheck/build, API contract, generated artifacts and planning checks; agent 1622 tests; `node planning/verify-matrix.js --suite fg-153 --timeout 900` 7/7 passed; overview/attention SQL smoke executed against local pilot PostgreSQL | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Real-time push (WebSocket/SSE) for attention items instead of polling/refresh | self | UX | follow-up suite | open |
| D2 | External alert delivery (email, Slack, webhooks) and escalation digests | self | Notifications | follow-up suite | open |
| D3 | Persistent unread/read/dismiss state and saved per-user views/digests | self | UX | follow-up | open |
| D4 | Cross-project bulk actions beyond existing per-item approve/reject/answer actions | self | Safety | follow-up | open |
| D5 | Team/workspace portfolio sharing beyond current owner/member visibility | self | Authorization | follow-up | open |
| D6 | Historical portfolio snapshots/trend charts beyond current live counts | self | Observability | follow-up | open |

## Decisions needed from the user

*No blocking decisions; the portfolio view is read-mostly and reuses canonical
approval/question/action endpoints. Quick actions stay per-item and keep their
existing authorization and audit rules; no second action store is introduced.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
