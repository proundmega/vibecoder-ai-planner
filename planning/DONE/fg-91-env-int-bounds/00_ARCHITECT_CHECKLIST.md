---
id: "fg-91"
title: "Validate Per-Key Integer Env Bounds at Startup"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 405
branch: "feat/fg-91-env-int-bounds"
depends_on: ["fg-86"]
---

# 00 — Validate Per-Key Integer Env Bounds at Startup (fg-91)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-81` D1 and `fg-86` D1 ask for per-key bounds instead of the service-level
clamps. Today a documented range such as `60–604800` is enforced by clamping in
the retention service after startup, so an operator typo silently changes the
cadence. The validator already knows how to parse integers (`fg-81`) and keeps
long values exact (`fg-83`, `fg-86`); this ticket gives each bounded integer key
an explicit `min`/`max` and rejects an out-of-range value at startup.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | An `optionalEnvVars` entry with `type: 'int'` may declare inclusive `min`/`max`. After normalization, a value below `min` or above `max` is invalid, the boundary itself is valid, and the error's `expected` names the range textually. | Tests assert `60`/`604800` are valid, `30`/`604801` are invalid with `an integer between 60 and 604800`, and a zero-padded boundary normalizes. |
| FR2 | Bounds are declared for the documented git webhook/merge integer ranges: retention interval `60–604800`, batch `1–1000`, max batches `1–20`, alert threshold `1–100`, secret grace `0–2592000`, merge-queue max attempts `1–10`, retry base `5–3600`, and merge-update poll attempts/seconds `1–10`; `PORT` is `1–65535`. The four merge keys join the validated set with defaults `3`, `60`, `3` and `2`. | A table-driven test covers each default, both boundaries and both out-of-range sides; the poll vars reject `3abc` under the shared digit rule. |
| FR3 | `.env.example` and the README say that an out-of-range value fails startup for the keys bounded here; the service clamps stay as defense-in-depth for direct calls that skip validation, and ranges deferred to D1 keep clamping. | The notes and the affected comments name the startup rejection for the enforced ranges; the README rows include the secret-grace maximum and the PORT range. |
| NFR1 | Digits-only parsing, defaults, whitespace trimming, leading-zero stripping, the global `Number.MAX_SAFE_INTEGER` ceiling and unbounded keys are unchanged. | The existing env-validation suite passes; a value above the safe bound on an unbounded key still reports the `fg-86` message. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The documented ranges are the intended operating bounds and are small enough to compare textually. | A valid deployment value would fail startup. | Ranges come from the service constants and `.env.example`; every bound is below the safe-integer ceiling. |
| A2 | Startup validation is the normal path (`index.js` requires `envValidation`). | A service-level clamp would still run unvalidated. | `backend/src/index.js` requires the module; clamps remain for direct callers. |

## Change impact

One module (`backend/src/utils/envValidation.js`), its unit test, and the env
docs. No API, DB, frontend, agent-boundary, permission or deployment-shape
change. Operators with an out-of-range value now get a startup failure instead
of silent clamping.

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
| Plan merged | #405 (plan and implementation together), merged `26355709` | ☑ |
| Implementation completed | `9c903374` (feature commit; final head `df8ff5df`) | ☑ |
| Verification results | `03` → Results (backend 200/2838; env validation 33; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Apply per-key bounds to the remaining documented ranges (agent fix session and lease, merge-verify delay/batches, fixer attempts/rounds, GitHub token TTL, conditional merge-queue interval) | self | Reliability | fg-101 | in review (fg-101 #422) |
| D2 | Replace the global `Number.MAX_SAFE_INTEGER` ceiling with an explicit max on every int key | fg-86 D1 | Reliability | follow-up | open |

## Decisions needed from the user

*None; rejecting a documented out-of-range value at startup is the policy `fg-81` D1 asked for.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
