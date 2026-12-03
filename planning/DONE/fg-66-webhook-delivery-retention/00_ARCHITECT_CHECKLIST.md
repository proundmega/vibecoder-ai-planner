---
id: "fg-66"
title: "Webhook Delivery Retention and Metrics"
status: done
priority: "P2"
effort: "Medium"
scope: "Backend"
created: "2026-12-02"
updated: "2026-12-02"
pr: 339
branch: "feat/fg-66-webhook-delivery-retention"
depends_on: ["fg-63"]
---

# 00 — Webhook Delivery Retention and Metrics (fg-66)

> **Owns:** status, status evidence, ticket map, readiness/completion gates,
> deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`), exact file operations (`04`).

## Why this ticket exists

`fg-63` records one row per accepted webhook delivery in
`git_webhook_deliveries`; the `fg-65` audit API makes those rows readable.
Neither bounds the table. A long-lived project therefore grows an audit table
without a delete path and has no visibility into how many deliveries are
retained or whether the retention job is healthy. This ticket implements
`fg-63` D8 and resolves `fg-65` D1 with a bounded, observable retention job.

## Ticket map

| Doc | Present | Note |
|---|---|---|
| `01_ARCHITECT_REQUIREMENT.md` | ☑ | FR1–FR5, NFR1–NFR4 |
| `02_ARCHITECT_DESIGN.md` | ☑ | cutoff, batching, metrics, scheduling, failure modes |
| `03_ARCHITECT_IMPLEMENTATION.md` | ☑ | work order, matrix, results |
| `04_SPECIFICATION.md` | ☐ | not needed |
| `05_RUNBOOK.md` | ☐ | not needed |

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement
- [x] `01` has assumptions and change impact; `02` has failure modes and security considerations
- [x] `02` records the current-state audit and the chosen design
- [x] `03` has a verification-matrix row for every `FR*`/`NFR*`
- [x] Tests are named with their requirement ID
- [x] Deferred register below is complete; out-of-scope items are recorded here
- [x] Open decisions are answered or explicitly accepted as assumptions
- [x] No fact is duplicated across documents
- [x] Dependent suites are reconciled (`fg-63` D8 and `fg-65` D1 point here)
- [x] Review policy applies: independent reviewer, evidence-backed findings, blocking-only fix rounds
- [x] Status evidence below matches the intended status

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #339 (plan and implementation together) | ☑ |
| Implementation merged | `01ce1b39` (PR #339) | ☑ |
| Verification results | `03` → Results (backend 197/2720 unit; integration 32 suites/281 tests, 1 skipped; lint 0 errors; Compose render verified) | ☑ |
| Suite closed | #339, merged `01ce1b39`; D8 done and fg-65 D1 reconciled | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-project retention overrides; the first slice uses one global window | self | Operations | follow-up | open |
| D2 | Archival to cold storage or export before deletion | self | Observability | follow-up | open |
| D3 | Alerts when retention has not succeeded recently or failures accumulate | self | Observability | fg-76 | done (fg-76 #371, `64d64996`) |
| D4 | Operator-tunable interval and batch size env vars; the first slice hardcodes 6h/1000/20 | self | Developer experience | fg-74 | done (fg-74 #366) |
| D5 | Retention for other audit tables (`notifications`, `harness_events` already has its own) | self | Observability | follow-up | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default retention window | 30 / 90 / keep forever until configured | 90 days: low-volume audit history survives a quarter; `0` is the explicit keep-forever opt-out | 90 days (accepted) |
| 2 | Scope of the first slice | per-project overrides / one global window | One global window; per-project is D1 | global (accepted) |

## Relationship to other suites

- `fg-63` D8 is implemented here; the done suite's deferred row points at this
  suite.
- `fg-65` D1 (retention/pruning and delivery metrics) is implemented here; the
  `fg-65` audit viewer shows only the retained window. `fg-65` D1 is
  reconciled here to `done (fg-66 #339)`; #337/#340 merged first.
- `fg-64`/`fg-65` UI and API work are independent; this suite touches no
  receiver, route, controller or frontend contract.
