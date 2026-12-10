---
id: "fg-121"
title: "Rate-Limit Manual Merge-Queue Forcing"
status: done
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
| FR1 | The force route allows at most 10 calls per authenticated user in a rolling 60-second window; the next call returns 429 with the standard `RATE_LIMITED` envelope and `Retry-After`, and never reaches the merge service. | Route test sends 11 owner requests: the first 10 return 200 and the 11th is 429 with `success: false`, `error.code: RATE_LIMITED`, `retryAfter`, and the service called 10 times. |
| FR2 | The limit is keyed by the authenticated user, not the client IP, so two users behind one address do not share a bucket; the limiter falls back to the IP when no user identity is present. | Middleware test runs two users on the same IP and blocks only the one over the limit. |
| FR3 | The per-user force limit applies even when the client IP is whitelisted; the shared limiter keeps its IP-whitelist bypass by default for the auth routes. | Middleware test: a whitelisted IP bypasses the default limiter but is blocked when `skipIpWhitelist` is set. |
| NFR1 | No schema or migration. The force route's contract gains a documented 429 with the standard `RATE_LIMITED` envelope, and its regenerated spec/client are part of this PR; calls below the limit and the `INTEGRATION_TESTS=1` bypass are unchanged. | Existing force/merge-queue suites and `check-generated-api.sh` pass; the 429 body and the generated artifacts are asserted. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Ten force calls per minute is enough for manual triage while still bounding provider work. | An operator could hit a 429 during a large incident; `Retry-After` tells them when to retry. | The limit is a small constant; making it env-configurable is deferred D1. |
| A2 | The route already authenticates before the limiter, so `req.user.userId` or `req.user.id` is available. | The key would fall back to IP and could collide behind NAT. | Middleware order is `verifyToken` then the limiter; the route test exercises the user key. |
| A3 | Reusing the shared sliding-window limiter keeps Redis and in-memory behavior consistent with the auth routes. | A second limiter implementation would drift. | The middleware change adds only optional behavior; the default stays IP-based with the legacy body and whitelist bypass. |
| A4 | A trusted-network bypass is not appropriate for this operator action because each force re-runs provider checks and the merge path. | A whitelisted operator is also limited; the 429 carries a retry hint. | The route opts into `skipIpWhitelist`; the middleware test covers both modes. |

## Change impact

`rateLimiter` gains optional `keyGenerator`, `skipIpWhitelist` and
`standardErrorEnvelope` behavior; the defaults keep the client-IP bucket, the
whitelist bypass and the legacy auth-route body. The force route opts into the
user key, the whitelist opt-out and the standard error envelope, and documents
the 429 in the regenerated spec/client. The force service, merge gate, event
and audit behavior are unchanged.

Failure modes and security:

- A non-owner still counts against the limit but the merge service is never
  called; the limiter runs before the permission middleware.
- The force route's 429 uses `{ success: false, error: { code: 'RATE_LIMITED',
  message, retryAfter } }` plus `Retry-After`/`X-RateLimit-*`; the auth routes
  keep their existing body.
- The force route opts out of the IP-whitelist bypass, so trusted addresses are
  still bounded; the default limiter behavior is unchanged.
- No new storage: the key is held in Redis or the existing in-memory fallback
  with the same window/TTL as the auth routes.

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
| Plan + implementation | PR #470 implementation `c296a30a`, review fix `5a4dd418`; merge head `3a79b5f9` | ☑ |
| Verification results | `03` → Results (backend full 2960; targeted 108; lint 0 errors); Jenkins PR-470 #4 (`7cab8862`) SUCCESS; merged as `3a79b5f9` | ☑ |
| Suite closed | #470 merged `3a79b5f9`; `fg-118` D2 / `fg-120` D2 closed; D1 done in fg-122 (#473, `c5b5eb94`); D2 done in fg-128 (#495, `40f42c45`) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Make the force limit and window env-configurable | self | Operations | done in `fg-122` | done (#473, `c5b5eb94`) |
| D2 | Per-entry force cooldown with a UI countdown | self | UX | done in `fg-128` | done (#495, `40f42c45`) |

## Decisions needed from the user

*None; the limit is per authenticated user and applies on whitelisted IPs (the
default limiter behavior is unchanged), and the route still runs every merge
gate.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
