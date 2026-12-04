---
id: "fg-83"
title: "Preserve Large Integer Env Values"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-03"
pr: 389
branch: "feat/fg-83-large-int-env"
depends_on: ["fg-81"]
---

# 00 — Preserve Large Integer Env Values (fg-83)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-81` normalizes accepted integer env values with `String(Number(trimmed))`.
A long digit string therefore loses its exact form (`1e+21`) or becomes
`Infinity`, even though no max is enforced yet. Stripping leading zeros
textually preserves the digits and keeps normal values unchanged.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `type: 'int'` normalization removes leading zeros textually without converting through `Number`, so any length of digit string is preserved exactly (`0` stays `0`, `0008080` → `8080`). | Unit tests assert a 30-digit value survives byte-for-byte and that `'0000'` → `'0'`, `' 0008080 '` → `'8080'`. |
| NFR1 | Ordinary values, the digits-only validation and the whitespace-only default path behave exactly as in `fg-81`; no new startup failure is introduced. | Existing env-validation tests pass unchanged. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The value is already digits-only before normalization (`fg-81`). | Textual stripping could keep a malformed value. | The strict `^\d+$` check runs first. |
| A2 | Consumers that need a number parse it where they use it; startup only normalizes the string form. | A huge value would still fail later at the consumer. | `D1` tracks an explicit max policy. |

## Change impact

`n/a` — one normalization expression in `validateEnv` plus tests. No API, DB,
frontend, agent-boundary, permission or deployment-shape change.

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
| Plan merged | #389 (plan and implementation together), merged `12a2e43b` | ☑ |
| Implementation completed | `12a2e43b` (feature `fd876f28`) | ☑ |
| Verification results | `03` → Results (backend 199/2812; env validation 29; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Explicit max policy for integer env values above `Number.MAX_SAFE_INTEGER` (reject or document) | fg-81 D2 | Reliability | fg-86 | in review (fg-86 #395) |

## Decisions needed from the user

*None; the max policy is implemented by `fg-86`: values above `Number.MAX_SAFE_INTEGER` fail startup, while textual digit preservation still applies within the cap.*

## Relationship to other suites

- `fg-86` bounds this suite's "any length" normalization: values above
  `Number.MAX_SAFE_INTEGER` are rejected at startup; textual digit preservation
  still applies within the cap.

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
