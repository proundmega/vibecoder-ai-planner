---
id: "fg-122"
title: "Env-Configurable Force Rate Limit"
status: in_review
priority: "P3"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-07"
updated: "2026-12-07"
pr: 473
branch: "feat/fg-122-force-limit-env"
depends_on: ["fg-121"]
---

# 00 — Env-Configurable Force Rate Limit (fg-122)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-121 limits the manual merge-queue force route to a hard-coded 10 calls per
user per 60 seconds. Deployments differ in review volume and provider cost, and
an operator may need a stricter or looser window without a code change. fg-121
D1 asks for the limit and window to be configurable.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `MERGE_FORCE_RATE_LIMIT` (1..1000, default 10) and `MERGE_FORCE_RATE_WINDOW_SECONDS` (1..3600, default 60) configure the force limiter. Startup validation rejects non-integers and out-of-range values; the config helper falls back for missing/invalid direct input. | Config tests cover defaults, overrides and fallbacks; the env-validation bounds test covers both keys at min/max and outside the range. |
| FR2 | The force route resolves the config per request, so a deployment (or test) with a lower limit blocks earlier; the default preserves fg-121's 10/60 behavior. | Route test sets `MERGE_FORCE_RATE_LIMIT=2`, sends 3 owner requests, sees 200/200/429 and 2 service calls. |
| NFR1 | No schema, migration or error-shape change; Compose and `.env.example` pass the keys, and the OpenAPI description is refreshed with the regenerated spec/client. Other routes are unchanged. | Existing suites pass; `check-generated-api.sh` is current; the compose/env lines carry the defaults. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Reading two small env values per force request is negligible. | A hot path would add parsing overhead; force is a rare manual action. | The route test exercises the per-request path. |
| A2 | Startup validation is the authority; the helper's fallback is only for direct callers/tests. | An invalid runtime edit would silently use the default instead of failing. | `envValidation` rejects non-integers/out-of-range before startup; config tests cover the fallback. |
| A3 | Seconds are a sufficient window granularity. | Sub-second windows would need a different key. | The env key is explicitly `..._WINDOW_SECONDS` with a 1..3600 bound. |

## Change impact

A new `mergeForceRateLimitConfig` helper reads the two env keys; the force route
wraps the shared limiter in a resolver so the limit/window are read per request.
`envValidation` gains bounded int keys, `.env.example` and Compose expose them,
and the OpenAPI description changes (regenerated artifacts). The limiter keys,
whitelist opt-out, standard 429 envelope and merge gate are unchanged.

Failure modes and security:

- Invalid or out-of-range env values fail startup instead of silently disabling
  the limit.
- A zero/negative direct value falls back to the documented default.
- The bucket remains the authenticated user (or IP fallback); the force limit
  still applies on whitelisted IPs and every merge gate still runs.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Surface the effective force limit/window in the settings UI | self | UX | follow-up; no settings surface for the queue yet | open |
| D2 | Hot-reload the limit without a restart | self | Operations | follow-up; env is read per request but startup validation bounds it | open |

## Decisions needed from the user

*None; the defaults match fg-121, startup keeps rejecting invalid bounds, and
the force gate is unchanged.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
