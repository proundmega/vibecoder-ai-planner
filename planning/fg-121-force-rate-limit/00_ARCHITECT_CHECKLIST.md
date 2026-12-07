---
id: "fg-121"
title: "Rate-Limit Manual Merge-Queue Forcing"
status: in_review
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-07"
updated: "2026-12-07"
pr: 470
branch: "feat/fg-121-force-rate-limit"
depends_on: ["fg-118"]
---

# 00 — Rate-Limit Manual Merge-Queue Forcing (fg-121)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-118 added a human-only force that clears one queued entry's backoff and
re-enters the normal merge gate. Nothing stops a caller from hammering that
route, which repeatedly re-runs provider checks and the merge path. fg-118 D2
asks for a limit on repeated force calls.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The force route allows at most 10 calls per authenticated user in a rolling 60-second window; the next call returns 429 with `Retry-After` and never reaches the merge service. | Route test sends 11 owner requests: the first 10 return 200 and the 11th is 429 with the service called 10 times. |
| FR2 | The limit is keyed by the authenticated user, not the client IP, so two users behind one address do not share a bucket; the limiter falls back to the IP when no user identity is present. | Middleware test runs two users on the same IP and blocks only the one over the limit. |
| NFR1 | No schema, migration or API-contract change; calls below the limit keep the existing force behavior, and the existing `INTEGRATION_TESTS=1` limiter bypass is unchanged. | Existing force/merge-queue suites pass; no OpenAPI or generated-client diff. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Ten force calls per minute is enough for manual triage while still bounding provider work. | An operator could hit a 429 during a large incident; `Retry-After` tells them when to retry. | The limit is a small constant; making it env-configurable is deferred D1. |
| A2 | The route already authenticates before the limiter, so `req.user.userId` or `req.user.id` is available. | The key would fall back to IP and could collide behind NAT. | Middleware order is `verifyToken` then the limiter; the route test exercises the user key. |
| A3 | Reusing the shared sliding-window limiter keeps Redis and in-memory behavior consistent with the auth routes. | A second limiter implementation would drift. | The middleware change only adds an optional key generator; the default remains IP-based. |

## Change impact

`rateLimiter` gains an optional `keyGenerator` used for the bucket key; the
default stays the client IP, so auth routes are unchanged. The force route adds
the limiter after `verifyToken` and before path validation and the controller.
The force service, merge gate, event and audit behavior are unchanged.

Failure modes and security:

- A non-owner still counts against the limit but the merge service is never
  called; the limiter runs before the permission middleware.
- The response is the existing limiter shape (`429`, `Retry-After`,
  `X-RateLimit-*`), not the standard error envelope.
- No new storage: the key is held in Redis or the existing in-memory fallback
  with the same window/TTL as the auth routes.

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
| D1 | Make the force limit and window env-configurable | self | Operations | follow-up; follow the auth limiter constants | open |
| D2 | Per-entry force cooldown with a UI countdown | self | UX | follow-up; the API already returns `Retry-After` | open |

## Decisions needed from the user

*None; the limit is per authenticated user, the route still runs every merge
gate, and the shared limiter keeps the existing Redis/in-memory behavior.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
