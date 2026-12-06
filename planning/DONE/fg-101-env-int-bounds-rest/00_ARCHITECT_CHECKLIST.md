---
id: "fg-101"
title: "Extend Integer Env Bounds to the Remaining Backend Ranges"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 422
branch: "feat/fg-101-env-int-bounds-rest"
depends_on: ["fg-91"]
---

# 00 — Extend Integer Env Bounds to the Remaining Backend Ranges (fg-101)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-91` added per-key `min`/`max` validation but deliberately left the other
documented ranges clamping at runtime. This ticket finishes the backend-read
ranges: GitHub token TTL, merge-verify poll/batches, merge-queue lease, and the
opt-in merge-queue interval (where `0` disables the worker and any other value
must be `10–3600`). The `FIX_*` ranges stay agent-side because `AgentConfig`
already validates them and the API never reads them.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The validator bounds `GITHUB_TOKEN_TTL_SECONDS` `60–3600`, `MERGE_VERIFY_POLL_SECONDS` `5–300`, `MERGE_VERIFY_MAX_BATCHES` `1–20` and `MERGE_QUEUE_LEASE_SECONDS` `30–86400`; boundaries pass and either side fails with the range in `expected`. | A table test covers each default, both boundaries and both out-of-range sides; the keys join the validated set. |
| FR2 | `MERGE_QUEUE_INTERVAL_SECONDS` accepts `0` (disabled) or `10–3600`; `1–9` and above `3600` fail with `0 or an integer between 10 and 3600`. | Tests assert `0`, `10` and `3600` pass; `9` and `3601` fail with that message. |
| FR3 | `.env.example` and the README say these ranges fail startup (not clamp), including the `0-or-range` merge-queue interval and the lease. | The merge blocks name the enforced ranges; the README list covers all five keys, including the GitHub token TTL. |
| NFR1 | Digits-only parsing, defaults, zero stripping, the safe-integer ceiling, the previously bounded keys and the unbounded ones are unchanged. | The existing env-validation suite passes unchanged. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The service constants are the intended ranges. | A valid deployment value would fail startup. | Bounds mirror `GitHubAppAuthService`, `PostMergeVerificationService`, `MergeQueueService` and `index.js`. |
| A2 | `FIX_*` settings are agent-only and already validated by `AgentConfig`. | The API would reject an agent setting it does not read. | `agent/.../AgentConfig.java` clamps `1–60` and the lease; no backend read exists. |

## Change impact

One validator module, its unit test and the env docs. No API, DB, frontend,
agent-boundary, permission or deployment-shape change. Operators with an
out-of-range value now fail startup instead of being silently clamped.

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
| Plan merged | #422 (plan and implementation together), merged `5ff71647` | ☑ |
| Implementation completed | `d4112af7` (feature commit; final head `a1c4da2b`) | ☑ |
| Verification results | `03` → Results (backend 200/2844; env validation 35; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Replace the global `Number.MAX_SAFE_INTEGER` ceiling with an explicit max on every int key | fg-86 D1 | Reliability | fg-106 | done (fg-106 #436) |
| D2 | Add startup bounds for agent-only `FIX_*` settings (already validated by `AgentConfig`) | self | Reliability | AgentConfig | done (clamped 1–60 + lease 60–derived; `AgentConfigTest`) |

## Decisions needed from the user

*None; the remaining backend ranges are bounded exactly as their services document.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
