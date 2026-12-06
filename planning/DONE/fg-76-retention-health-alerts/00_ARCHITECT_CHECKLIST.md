---
id: "fg-76"
title: "Webhook Retention Health Alerts"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 371
branch: "feat/fg-75-retention-health-alerts"
depends_on: ["fg-66", "fg-74"]
---

# 00 — Webhook Retention Health Alerts (fg-76)

> Light suite: one backend service plus its Compose/env wiring; no API, DB,
> auth, migration or agent-boundary change.

## Why this ticket exists

`fg-66` exposes a failure counter and last-success timestamp, but a failed pass
only writes a generic log line, so retention can stop unnoticed. This ticket
adds deduplicated failure/staleness alerts and gauges (`fg-66` D3).

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Count consecutive failed passes; at `GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD` (default 3) log one `alert (failures)` line and set `..._consecutive_failures` plus `..._alert{reason="failures"}=1`. A persistent failure does not repeat the alert. | With a rejecting service and threshold 2: pass 1 logs the failure only, pass 2 logs one alert, pass 3 adds none. |
| FR2 | When the last success is at least two intervals old, a failed pass logs one `alert (stale)` line and sets `..._alert{reason="stale"}=1`. | One success then two failed ticks at 60s yields the stale alert on the second failure. |
| FR3 | A successful pass resets the streak and every alert gauge to 0, logs one recovery, and a later streak alerts again. | Success after an alert clears the gauges and logs `recovered` once; a further failure logs a new alert. |
| NFR1 | Read the threshold from env with default 3 and clamp 1–100; invalid values fall back. Compose forwards it with the default; `.env.example`/`README.md` document it. | Resolver default/clamp/fallback tests; wiring test asserts forwarding, interpolation and the `3` default. |
| NFR2 | A pass that throws synchronously is caught; the loop still schedules and runs the next tick. | A first synchronous throw records a failure and the next interval still calls the service; a later success recovers. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Logs plus gauges are the alerting surface; there is no paging yet. | Operators still need a log/metric consumer. | `bp-76` owns Prometheus. |
| A2 | Two intervals is a fair staleness bound for 60s–7d. | Noisy at short intervals or late at long ones. | Derived from the interval; 6h → 12h. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Backend service | `start()` tracks the streak/last success, alerts and recovers | `GitWebhookDeliveryRetentionService.js` |
| Metrics | New `consecutive_failures` and `alert{reason}` gauges | `GitWebhookDeliveryMetrics.js` |
| Deploy/docs | Compose forwarding; env example and README | `docker-compose.yml`, docs |
| Rollback | Revert the commit; no schema or API change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #371 (plan and implementation together), merged `64d64996` | ☑ |
| Implementation completed | `64d64996` (feature `0f5e3207`) | ☑ |
| Verification results | `03` → Results (backend 199/2787; retention 33; wiring 7; planning fixtures 16) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Prometheus alert rules and paging for the new gauges | self | Observability | bp-76 | open |
| D2 | Retention health on an admin endpoint/dashboard | self | Observability | fg-109 | in review (fg-109 #445) |
| D3 | Startup validation of the new env value | fg-74 D1 | Observability | fg-79 | done (#380) |

## Decisions needed from the user

*None.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
