---
id: "fg-126"
title: "Merge Queue Force-Limit Policy Read"
status: done
priority: "P3"
effort: "Small"
scope: "Backend + Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 488
branch: "feat/fg-126-force-limit-policy"
depends_on: ["fg-122", "fg-125"]
---

# 00 — Merge Queue Force-Limit Policy Read (fg-126)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-121/fg-122 put the manual force route behind an env-configured per-user
limit, but operators cannot see the effective value and only learn it from a
429. fg-125 added the merge-queue panel, so fg-122 D1 (surface the limit/window)
can now be closed with an additive read route and a header line. The same slice
corrects the `MergeQueueForceResult.stale` type recorded as fg-125 D6.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GET /api/v1/git/:projectId/merge-queue-policy` returns the effective force limit and window seconds from the same env helper the limiter uses, with the queue-read authorization (owner/super-admin, node grant preserved). | Route tests assert defaults, env overrides and a non-owner 403. |
| FR2 | The merge-queue panel shows "Force limit: N per Ms" when the policy read succeeds; a policy read failure never hides or blocks the queue list, and Refresh updates both. | Component tests assert the line, tolerate a rejected policy read, and refresh both reads. |
| NFR1 | The backend change is additive (one route + JSDoc/OpenAPI regeneration); no schema, validator or breaking contract change. The frontend uses the hand-written API module. | Backend/frontend suites, typecheck and lint pass; `openapi-generated.json` is regenerated. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The limiter is per authenticated user and global, so the same values apply to every project. | A per-project display would be misleading. | The route reads `mergeForceRateLimitConfig()` exactly like `forceRateLimiter`; fg-122 tests own the bounds. |
| A2 | Policy visibility matches queue visibility. | A member could read the limit without the queue. | The route reuses `requireProjectAccess` with the queue's message and node grant. |
| A3 | A failed policy read is informational only. | The panel would fail for a non-essential line. | The component keeps `policy = null` on error and still renders the list. |

## Change impact

Adds a read route and controller action that call
`mergeForceRateLimitConfig()`, plus `fetchMergeForceLimit` and a header line in
`MergeQueuePanel.vue`. It also widens `MergeQueueForceResult.stale` to the
array the backend returns. No schema, queue behavior, limiter behavior or
authorization change.

Failure modes and security:

- The route exposes only the limit/window (already documented by the 429
  response); it does not expose env or credentials.
- Authorization is the existing queue read check; a non-owner gets the same
  403 as the list route.
- A policy failure cannot block the list or the force control.

## Readiness gate (before implementation)

- [x] Scope is one layer (one additive route + one panel line).
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or breaking API-contract change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #488; feature `00aafa83`, review fix `bc938469`; master merge `ef07d33e`; merge head `b8d6d059` | ☑ |
| Verification results | `03` → Results (backend 2987; frontend 720/74; targeted 25; typecheck; lint 0 errors); merged master `eab90226`; Jenkins PR-488 #9 (`92cb5f52`) SUCCESS; merged as `b8d6d059` | ☑ |
| Merge | #488 merged `b8d6d059`; fg-122 D1 and fg-125 D6 closed; fg-126 D1-D3 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Show the remaining force calls in the current window | self | UX | follow-up; needs limiter counters, not just config | open |
| D2 | Expose other queue policy knobs (max attempts) on the same route | self | UX | follow-up; additive fields | open |
| D3 | Allow a per-project force-limit override | self | Operations | follow-up; the limiter is global today | open |

## Decisions needed from the user

*None; the values stay global and env-owned, matching fg-121/fg-122.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
