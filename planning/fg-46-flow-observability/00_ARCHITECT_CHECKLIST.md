---
id: "fg-46"
title: "Flow and Harness Observability"
status: in_review
priority: "P2"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-10-31"
updated: "2026-12-30"
pr: 657
branch: "feat/fg-46-flow-observability"
depends_on: ["fg-30", "fg-31", "fg-32", "fg-33", "fg-36", "fg-41", "fg-44", "fg-45"]
---

# 00 — Flow and Harness Observability (fg-46)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The system now completes the build -> review -> fix -> merge cycle and has QA,
completion-judge, budget and multi-agent task tables, but operators still cannot
answer "where is work piling up and which stage is the bottleneck?" from a
read-only API or UI. This Phase-0 delivery adds the canonical JavaScript
`deriveStage` stage model, a JWT-scoped flow metrics endpoint and a Vue flow
view without adding migrations or the Prometheus/Grafana stack.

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
| Plan merged | n/a (legacy deferred suite refreshed with implementation) | ☐ |
| Implementation completed | PR #657 (`a667b68d`) | ☑ |
| Implementation in review | PR #657 | ☑ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Evaluation quality metrics panel from fg-37 eval runs | fg-37 | Quality | fg-37 | open |
| D2 | Provider latency, error/4xx/5xx/429 counters and per-request rate instrumentation (returned as `null`) | fg-41 | Observability | fg-41 | open |
| D3 | Prometheus gauges/counters, Grafana dashboards, alerts and retention policy | self | Observability | none | open |
| D4 | Structured completion-judge verdict events (`judge` stays `null` until emitted) | fg-161 | Observability | fg-161 | open |
| D5 | Time-to-approval metric and PR webhook merge/conflict evidence beyond `merge_queue` | self | Observability | none | open |
| D6 | Exact stage history from `ticket_phases` (status-first path writes only `status`; ages remain approximate `updated_at`) | self | Observability | fg-45 | open |
| D7 | Multi-host/agent storage aggregation (Phase 0 reports backend host `statfs` only) | self | Observability | fg-59 | open |
| D8 | Real-PostgreSQL integration fixture for the full flow scan query set | self | Testing | none | open |

## Decisions needed from the user

*No decisions require user input; the design follows existing JWT,
`DASHBOARD_READ`, `ProjectAccessService` and harness tables.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
