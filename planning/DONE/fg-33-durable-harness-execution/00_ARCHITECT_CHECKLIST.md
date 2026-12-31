---
id: "fg-33"
title: "Durable Harness Execution"
status: done
priority: "P0"
effort: "Large"
scope: "Both"
created: "2026-10-31"
updated: "2026-11-03"
pr: 110
branch: "feat/fg-33-durable-harness-execution"
depends_on: ["fg-30"]
---

# 00 — Durable Harness Execution (fg-33)

> **Owns:** status, deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`), file operations (`04`).

## Relationship to fg-40

`fg-40` adds a separate task-run path (`work_task_id`, purpose `task`,
`harness_task_leases`, task-aware active/concurrency checks) on top of durable
runs/checkpoints; ticket-level `harness_leases`, runtime assignment and
publish-evidence invariants for taskless runs remain owned here.

**Related code:** `HarnessTicketProcessor`, `WorkspaceManager`, `AgentApp`,
`OpenCodeClient`, `HarnessRunService`, `api/harnessRuns.js`

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #110 | ☑ |
| Implementation merged | PR #110, merge commit `7c7a12d` | ☑ |
| Verification results | `03` → Results | ☑ |

## Why this ticket exists

Phase 1 keeps the whole run in memory: clone, OpenCode session, prompt,
verification and publish. If the agent process or container dies, the ticket
can stay locked, the workspace is orphaned, the OpenCode session is lost, and
there is no safe resume path. The `finally` cleanup only runs on a normal JVM
exit.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. Status and
deferred scope are owned by this document; `01`–`04` link here.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Structured harness event stream and replay | fg-30 | Observability | DONE/fg-41-harness-observability | done (#163/#165) |
| D2 | Run workspaces inside an isolated sandbox | fg-34 | Security | fg-34-harness-sandbox | done (fg-34 #126-#132) |
| D3 | Parallel worktrees and multi-agent leases | fg-40 | Agent | fg-40-multi-agent-orchestration | open |
| D4 | Ship run/lease events to log aggregation | bp-106 | Observability | bp-106 follow-up | open |
| D5 | Budget-aware retry policy | fg-38 | Billing | DONE/fg-38-harness-budgets-routing | done (#164) |
| D6 | CI process-kill matrix and live-session resume | self | Testing | none | open |
| D7 | Scheduled workspace pruning during long-lived runs | self | Storage | DONE/fg-58-supervisor-storage-lifecycle | done (#212) |
| D8 | Full workspace inventory (sizes/ages/disk metrics) | self | Storage | fg-59 D1 / fg-46 | open |
| D9 | Automatic dead-letter after N failed attempts (FR8) | self | Reliability | fg-30 #108 item 7 | done (fg-30 #108 item 7; durable attempt counts remain Phase 2) |
| D10 | Explicit force-clean-restart operator action (FR10) | self | Operability | fg-179-fleet-health-controls | scheduled (in review #664) |
| D11 | Cross-host run migration | self | Scope | none | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Automatic dead-letter vs manual-only for FR8 | implement now / defer | Mark the run dead_letter after `HARNESS_RETRY_PIN_ATTEMPTS`; keep durable attempt counts Phase 2 | Implemented (fg-30 #108 item 7) |
| 2 | Force-clean-restart action for FR10 | implement now / manual runbook | Manual runbook for slice 3 | Deferred |

## Completion gate

- [x] Every `FR*`/`NFR*` acceptance statement in `01` is met for slices 1-3
- [x] Verification matrix in `03` is green and results are recorded
- [x] `status` above is `done` and PR #110 is merged
- [x] Deferred register reflects what was actually left out
