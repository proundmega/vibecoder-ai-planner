---
id: "fg-110"
title: "Expose Webhook Retention Health to Platform Admins"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-06"
updated: "2026-12-06"
pr: 445
branch: "feat/fg-109-retention-health"
depends_on: ["fg-76"]
---

# 00 — Expose Webhook Retention Health to Platform Admins (fg-110)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-76` publishes the webhook-retention failure streak, stale/failure alerts and
inventory as Prometheus gauges, but an operator without metrics access cannot see
whether retention is running, stuck or disabled. `fg-76` D2 asks for an admin
endpoint (or dashboard) that surfaces the same health. This ticket adds a
read-only super-admin endpoint backed by the existing service and metrics.

Renumbered from `fg-109` to avoid the collision with `fg-109-lockfile-regeneration`;
the implementation branch keeps its original `feat/fg-109-retention-health` name.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GET /api/v1/admin/retention/health` requires a valid JWT with `USER_VIEW_ALL` (super-admin only). A missing token returns 401 and a non-admin role returns 403. | Route tests cover 401, 403 and 200. |
| FR2 | The response carries `status`, `retention` (`days`, `intervalSeconds`, `batchSize`, `maxBatches`, `failureAlertThreshold`, `staleAfterSeconds`), `inventory` (`rows` by outcome, `total`, `oldestReceivedAt`), `runtime` (`lastSuccessAt`, `consecutiveFailures`, `activeAlerts`), `inventoryAvailable` and `checkedAt`. | A service test asserts every field; the route test asserts the envelope and a representative payload. |
| FR3 | Status derivation: `disabled` when `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS=0`; `degraded` when the inventory query fails (200 with `inventory: null`, `inventoryAvailable: false`); `alerting` when the metrics report an active reason; `unknown` before the first successful pass; `healthy` otherwise. | One service test per branch. |
| NFR1 | The endpoint is read-only: it reuses the inventory query, adds no schema/env/migration/write path, and leaves the retention loop and existing gauges unchanged. | The existing retention suite passes; the new tests assert no writes. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The in-process retention gauges are the runtime health source; a multi-instance deployment reflects the instance that runs the loop. | Another instance could show `unknown` while the loop runs elsewhere. | The tunnel is the same one operators already scrape; the response says `unknown` rather than guessing. |
| A2 | `USER_VIEW_ALL` is super-admin-only, so it is a sufficient admin gate. | A lower role could read global retention counts. | `005_permission_system.sql` grants it only to `super_admin`. |
| A3 | A degraded inventory should return 200 with `degraded` instead of a 500 so the runtime state is still visible. | A database outage would hide the retention alerts. | The service catches the inventory error and returns `inventory: null`; the error text is not exposed. |

## Change impact

`GitWebhookDeliveryRetentionService.health()`, a `snapshot()` helper in
`GitWebhookDeliveryMetrics`, one read-only route in `api/v1/index.js`, tests and
this suite. No DB schema, env, migration, frontend or agent-boundary change.

Failure modes and security:

- Unauthenticated or non-admin callers are rejected before the service runs.
- The inventory query is static SQL with no user input.
- A failed inventory query degrades the response without leaking the error.
- The endpoint performs only `SELECT`/`COUNT`; it never purges or writes.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration, auth-model or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #445 (plan and implementation together), merged `4b2dc24f` | ☑ |
| Implementation completed | `78849028` (feature commit; final head `bdb90918`) | ☑ |
| Verification results | `03` → Results (merged master 202/2881; closeout head 202/2882; targeted 48/48; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Prometheus alert rules and paging for the existing gauges | fg-76 D1 | Observability | bp-76 | open |
| D2 | Frontend dashboard tile for this endpoint | fg-76 D2 | UX | follow-up | open |
| D3 | Per-project breakdown (retention is currently global) | self | Observability | follow-up | open |
| D4 | Cache the inventory aggregate per short TTL if admin polling grows | post-merge review | Operations | follow-up | open |

## Decisions needed from the user

*The admin route stays out of the OpenAPI spec, matching the existing
`/admin/ip-whitelist` routes; the README endpoint table documents it. A short
inventory cache is deferred (D4) until admin polling justifies it.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
