---
id: "fg-78"
title: "Expired Webhook Secret Cleanup"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 375
branch: "feat/fg-78-webhook-secret-cleanup"
depends_on: ["fg-72"]
---

# 00 — Expired Webhook Secret Cleanup (fg-78)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-72` keeps the previous webhook secret encrypted until its grace expires,
then ignores it at verification. The expired ciphertext stays in
`project_repos` until the next rotation overwrites it, which may never happen
for a repository that is never rotated again (`fg-72` D4). This ticket clears
expired previous secrets on a schedule without touching the current secret or a
live grace window.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GitProjectService.cleanupExpiredWebhookSecrets({ now })` clears `webhook_previous_secret_encrypted` and `webhook_previous_secret_expires_at` only where the expiry is at or before `now`, and returns the cleared row count without touching the current secret. | Unit tests assert the SQL/parameter and count; a real-DB test expires one row, keeps another live, and checks only the expired row is cleared. |
| FR2 | Cleanup runs once at startup and daily; it logs the count only when rows were cleared, logs failures without crashing, and its timer is stopped on shutdown. | Unit tests drive the exported starter with fake timers for the immediate tick, schedule, log and stop; `index.js` wires it into `gracefulShutdown`. |
| NFR1 | A failed cleanup never stops future passes and does not change webhook verification; the current secret always survives. | The failure path is unit-tested; the real-DB test verifies the new secret after cleanup. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A daily pass is enough; expired secrets are already rejected at verification. | A shorter window would need an interval setting. | `fg-72` ignores expired values; `D1` records configurability. |
| A2 | One row per repository makes batching unnecessary. | A future multi-generation design would need bounded batches. | `project_repos` keeps one previous generation (`fg-72` D1). |

## Change impact

`n/a` — backend service and startup scheduling only. It reuses the `fg-72`
columns; no API, DB schema, frontend, agent-boundary, permissions or
deployment-shape change. Risk is `medium` (not `low`) because the job deletes
secret material, even though only expired ciphertext is eligible.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #375 (plan and implementation together), merged `1dd4bc1d` | ☑ |
| Implementation completed | `1dd4bc1d` (feature `674e79f9`) | ☑ |
| Verification results | `03` → Results (backend 199/2782; `gitWebhooks` 33; rotation integration 5; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Configurable cleanup interval and a cleared-rows metric | self | Observability | fg-105 | done (fg-105 #433) |
| D2 | Bounded batching if a future generation model stores more rows | self | Operations | fg-117 | in review (fg-117 #457) |

## Decisions needed from the user

*None; the daily cadence follows the existing token-retention sweep.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
