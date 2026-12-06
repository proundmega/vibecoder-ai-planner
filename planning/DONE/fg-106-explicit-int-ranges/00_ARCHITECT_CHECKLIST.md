---
id: "fg-106"
title: "Give Every Integer Env Key an Explicit Range"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "medium"
created: "2026-12-06"
updated: "2026-12-06"
pr: 436
branch: "feat/fg-106-explicit-int-ranges"
depends_on: ["fg-101"]
---

# 00 — Give Every Integer Env Key an Explicit Range (fg-106)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-86` added a global `Number.MAX_SAFE_INTEGER` ceiling for unbounded integer
keys, and `fg-101` D1 asks to replace that fallback with an explicit range on
every key. This ticket bounds the remaining eleven keys, drops the global check,
and adds an invariant test so a future `type: 'int'` entry cannot ship without
`min`/`max`. The bounds are deliberately generous and chosen to match the
consumer's valid domain.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Every remaining int key declares an inclusive range: `AUTH_LOCKOUT_ATTEMPTS` 1–1000, `AUTH_LOCKOUT_WINDOW_MS` 1–86400000, `REQUEST_TIMEOUT_MS` 1000–600000, `SLOW_REQUEST_THRESHOLD_MS` 1–600000, `DATABASE_POOL_MAX` 1–1000, `DATABASE_IDLE_TIMEOUT_MS` 1–3600000, `DATABASE_CONNECTION_TIMEOUT_MS` 1–600000, `DATABASE_MAX_USES` 1–1000000, `GIT_WEBHOOK_RECEIVED_STALE_SECONDS` 0–604800, `GIT_WEBHOOK_DELIVERY_RETENTION_DAYS` 0–36500, `MERGE_VERIFY_INTERVAL_SECONDS` 0–3600 (default `300`). The four keys whose consumers use `parseInt(value) || default` start at `1` because `0` falls back to the default and is not representable. Boundaries pass; either side fails with the range. | A table test covers each default, both boundaries and both out-of-range sides (skipping below-min only where `0` is the minimum). |
| FR2 | The global safe-integer ceiling is retired: a new invariant test asserts every `optionalEnvVars` entry with `type: 'int'` has defined `min` and `max`. | The invariant test fails if a future int entry omits either bound; the old `MAX_SAFE_INTEGER` branch and constant are gone. |
| FR3 | `.env.example` and the README stop claiming a global safe-integer ceiling and document the ranges they list. | The header/note say out-of-range values fail startup and name the per-key ranges; the rows carry the new bounds. |
| NFR1 | Digits-only parsing, defaults, zero stripping, the previously bounded keys and the `0`-or-range merge-queue interval are unchanged. | The existing env-validation suite passes with only the superseded global-ceiling cases rewritten. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | These generous maxima cover real deployments. | A legitimate larger value would fail startup. | Defaults are far below each bound; timeouts are capped at 10 minutes and pools at 1000. |
| A2 | Removing the global ceiling is safe once every key is bounded. | A future unbounded key would accept huge values again. | The FR2 invariant test forces `min`/`max` on every int entry. |
| A3 | `0` is not a usable value for `AUTH_LOCKOUT_WINDOW_MS`, `SLOW_REQUEST_THRESHOLD_MS`, `DATABASE_IDLE_TIMEOUT_MS` or `DATABASE_CONNECTION_TIMEOUT_MS` because their consumers fall back to the default on a falsy parse. | Operators who set `0` expecting the default now fail startup instead of silently getting it. | The consumers use `parseInt(...) || default`; the bounds start at `1`. |

## Change impact

The validator, its tests and env docs. Operators with an out-of-range value in
one of the eleven keys now fail startup instead of running with an unexpected
value; for the four `parseInt(...) || default` keys, `0` no longer means the
default. No API, DB, frontend, agent-boundary, permission or deployment-shape
change.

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
| Plan merged | #436 (plan and implementation together), merged `39166fc5` | ☑ |
| Implementation completed | `44ca02f2` (feature commit; final head `c32dc36e`) | ☑ |
| Verification results | `03` → Results (env validation 38/38; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Add startup bounds for agent-only `FIX_*` settings (already validated by `AgentConfig`) | fg-101 D2 | Reliability | follow-up | open |

## Decisions needed from the user

*None; the bounds were agreed in the fg-101 D1 proposal. The four
`parseInt(...) || default` keys start at `1` because `0` is not representable.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
