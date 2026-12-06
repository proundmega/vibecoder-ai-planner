---
id: "fg-102"
title: "Record Merge, Rollback and Verification Outcomes"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-06"
pr: 428
branch: "feat/fg-102-merge-rollback-metrics"
depends_on: ["fg-36", "fg-41"]
---

# 00 — Record Merge, Rollback and Verification Outcomes (fg-102)

> Light suite: additive metrics in the existing Prometheus registry.

## Why this ticket exists

`fg-36` D3 asks for merge/rollback outcome measurement. The harness event
stream has audit rows and the reaper/budget metrics cover runs, but there is no
bounded metric that answers “how many merges, rollbacks and post-merge
verifications succeeded or failed, by provider?” This ticket adds those
counters and a merge-duration histogram so the evaluation harness and
dashboards can consume them without scanning the event store.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Merge attempts record an outcome and duration by provider; queue attempts record a count-only outcome in a separate metric. | `MergeService` records `merged`/`already_merged`/`failed` plus duration in `harness_merge_outcomes_total` / `harness_merge_duration_seconds`. `MergeQueueService` records `merged`/`retry`/`failed` in `harness_merge_queue_outcomes_total` (count-only). A queued merge increments both metrics, each for its own layer, so one attempt cannot add a second merge-gate outcome. |
| FR2 | Rollback attempts and resolutions record an outcome by provider. | `harness_rollback_outcomes_total{outcome,provider}` increments for `requested`, `already_requested`, `in_progress`, `already_completed`, `completed`, `reopened` and `failed`. |
| FR3 | Post-merge verification records its terminal outcome by provider. | `harness_merge_verification_outcomes_total{outcome,provider}` increments for `passed`, `failed` and `timeout` only for the transition winner. |
| NFR1 | Metrics are additive and best-effort: no DB/API/frontend/auth change, a metrics failure never fails the merge/rollback/verification, and labels stay bounded. | The metrics-failure tests keep the successful operation and log a warning; closed outcome/provider allowlists (including queue outcomes) normalize an unknown value to `unknown` (tested with `mystery`/`bitbucket` and a queue-specific `bogus` case); the existing merge, queue, verification and rollback suites pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The existing Prometheus registry and `/metrics` endpoint expose new counters and histograms automatically. | The metrics would not be scrapeable. | `metrics.js` registers every created metric; the registry is already served. |
| A2 | Provider and outcome labels are bounded (known providers, closed outcome sets). | Card-scoped labels could grow unbounded. | `labelValue` checks the closed allowlists and maps anything else to `unknown`; the unknown-label test covers it. |
| A3 | A metrics append is safe to swallow after logging. | A metrics outage would fail an otherwise successful merge. | Dedicated NFR1 tests for merge, rollback and verification. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Metrics | new merge/rollback/verification counters and a merge-duration histogram | `HarnessMetrics.js` |
| Merge service | records the outcome/duration around the existing merge path | `MergeService.js` |
| Rollback/verification | record terminal outcomes without changing behavior | `PostMergeRollbackService.js`, `PostMergeVerificationService.js` |
| DB/API/frontend/auth | none | readiness gate |
| Rollback plan | revert the additive metrics and the call sites | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database, API, auth, migration, frontend or agent-boundary change is involved.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #428, merged `059f8699` | ☑ |
| Implementation completed | `e9d0112e`; review fix `ab30dad8`; queue split `ca725582`; merge head `2bd7e536` | ☑ |
| Verification results | `03` Results (backend 2867 at content head `b2ae1369`; targeted 137; lint 0 errors); Jenkins PR-428 #12/#13 SUCCESS (final head `2bd7e536`) | ☑ |
| Suite closed | #428, merged `059f8699`; `fg-36` D3 closed; D1 remains deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Add dashboards/alerts that consume the new outcome metrics (Grafana/Prometheus rules) | self | Observability | follow-up | open |

## Decisions needed from the user

*None. The metrics reuse the existing registry and the closed outcome/provider
label sets.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
