---
id: "fg-119"
title: "Log When Webhook Secret Cleanup Reaches the Batch Cap"
status: done
priority: "P3"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-07"
updated: "2026-12-07"
pr: 465
branch: "feat/fg-119-cleanup-cap-log"
depends_on: ["fg-117"]
---

# 00 — Log When Webhook Secret Cleanup Reaches the Batch Cap (fg-119)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-117` bounds each previous-secret cleanup pass to a batch size and a maximum
number of batches. When every allowed batch is full, the cap stops the pass even
though more expired rows may still exist; the next tick eventually catches up,
but nothing tells an operator that the cleanup is falling behind. `fg-117` D1
asks for a log line at that point. This ticket emits one structured warning when
the cap is reached and stays quiet on a normal partial-batch drain.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | When a cleanup pass fills every allowed batch, emit exactly one `logger.warn` naming the batch cap and carrying structured `{ cleared, batchSize, maxBatches }` metadata. A pass that stops on a partial batch emits no warning. | Three service tests: three full batches of two warn once with the cap metadata; a full batch followed by a partial batch does not warn, including when the partial batch lands on the final allowed pass. |
| NFR1 | No return-shape, SQL, env, API, migration or frontend change; the cleared count and the partial-error accounting are unchanged. | The existing fg-117 tests pass unchanged; the full backend suite and lint pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Reaching the cap is the only reliable truncation signal without one extra probe query. | An exactly-full final batch that drained the table would also warn. | The message says more rows "may" remain; a false positive costs one log line, while a probe adds a query per pass. |
| A2 | The service already owns a logger suitable for this signal. | The caller would need a second log path. | `GitProjectService` already imports `utils/logger`; tests mock it. |
| A3 | The warning belongs on the pass, not per batch. | A busy table would log once per batch. | Only the completed loop (cap reached) logs; partial drains log nothing. |
| A4 | A persistent backlog warns once per cleanup tick while it remains. | A short cleanup interval could produce repeated warnings. | Intended; volume is bounded by `GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS` (daily by default). Throttling is D3. |

## Change impact

One loop counter and one guarded warning in
`GitProjectService.cleanupExpiredWebhookSecrets`, plus three unit tests. No
database schema, env, API, frontend or agent-boundary change.

Failure modes and security:

- Logging cannot change the returned count or mask a batch error; the error path
  still attaches `cleared` and rethrows before the warning.
- The metadata contains only counts and the configured cap, no secret material.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #465 (plan and implementation together), merged `d6772073` | ☑ |
| Implementation completed | `1409b912` (feature commit; final head `9eca3c89`) | ☑ |
| Verification results | `03` → Results (merged #465 206/2952; closeout head 206/2955 after #467; targeted 49/49; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Expose a cleanup "backlog/truncated" metric instead of only a log line | self | Observability | follow-up | open |
| D2 | Probe once more after the cap to distinguish "exactly drained" from "more remain" | self | Reliability | follow-up | open |
| D3 | Throttle or summarise the per-tick cap warning if a short cleanup interval floods logs | review | Operations | follow-up | open |

## Decisions needed from the user

*None; a capped pass warns, a partial drain stays quiet, and the return value is
unchanged.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
