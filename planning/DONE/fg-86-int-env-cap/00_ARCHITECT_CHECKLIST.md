---
id: "fg-86"
title: "Cap Integer Env Values at the Safe Integer Bound"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-04"
pr: 395
branch: "feat/fg-86-int-env-cap"
depends_on: ["fg-83"]
---

# 00 — Cap Integer Env Values at the Safe Integer Bound (fg-86)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-83` preserves long digit strings, but a value above
`Number.MAX_SAFE_INTEGER` is not exactly representable by the consumers that
parse it. `fg-83` D1 asks for an explicit policy. This ticket rejects such a
value at startup with a clear message instead of letting it drift silently.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Every `type: 'int'` value is rejected at startup when, after removing leading zeros, it is greater than `9007199254740991` (`Number.MAX_SAFE_INTEGER`); the boundary itself is accepted. The comparison is textual, so no rounding is involved. | Unit tests assert `9007199254740991` is valid, `9007199254740992` and a 30-digit value are invalid with the cap in `expected`, and zero-padded `0009007199254740991` normalizes to the boundary. |
| FR2 | `.env.example` and the README document that integer values above the safe bound fail startup. | The global integer note and the retention comments name the cap; the README env table carries the same rule. |
| NFR1 | Digits-only validation, the non-numeric error, defaults, whitespace trimming and leading-zero normalization are unchanged below the cap. | Existing env-validation tests pass unchanged except the superseded long-value case. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | No documented env variable needs a value above `Number.MAX_SAFE_INTEGER`. | A legitimate huge value would stop startup. | Every default is small; the cap is JavaScript's exact-integer bound. |
| A2 | After stripping leading zeros, equal-length digit strings compare correctly as strings. | The boundary could be misjudged. | Tests at MAX, MAX+1 and a zero-padded MAX. |

## Change impact

`n/a` — one comparison in `validateEnv`, the `.env.example` comment and tests.
No API, DB, frontend, agent-boundary, permission or deployment-shape change.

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
| Plan merged | #395 (plan and implementation together), merged `fb2f50e5` | ☑ |
| Implementation completed | `fb2f50e5` (feature head `cf9652a3`) | ☑ |
| Verification results | `03` → Results (backend 199/2824; env validation 30; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-key min/max metadata instead of one global safe-integer cap | fg-81 D1 | Reliability | fg-91 | done (fg-91 #405); the global ceiling stayed as the fallback until fg-106 (#436) retired it |

## Decisions needed from the user

*None; rejecting an unrepresentable value is the conservative policy `fg-83` D1 asked for.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
