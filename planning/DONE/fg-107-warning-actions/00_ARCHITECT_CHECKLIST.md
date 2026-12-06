---
id: "fg-107"
title: "Actionable Secret-Usability Warnings"
status: done
priority: "P3"
effort: "Small"
scope: "Both"
template: full
risk: "low"
created: "2026-12-05"
updated: "2026-12-06"
pr: 437
branch: "feat/fg-107-warning-actions"
depends_on: ["fg-104"]
---

# 00 — Actionable Secret-Usability Warnings (fg-107)

> **Full suite.** Requirements live in `01`, design in `02`, verification and
> results in `03`. Cross-layer: a nullable API field and a card action.

## Why this ticket exists

`fg-104` warns when a secret cannot be decrypted but offers no fix, and reports
`currentSecretUsable: false` when no secret is stored at all, which API
consumers can misread as corruption. This closes `fg-104` D1 and D2.

## Readiness gate (before implementation)

- [x] `01` has numbered requirements with testable acceptance statements.
- [x] `01` has assumptions/change impact; `02` has the current-state audit,
      design, failure modes and security sections.
- [x] `03` maps every requirement to a test; tests carry the requirement ID.
- [x] Deferred register is complete; `fg-104` D1/D2 are linked.
- [x] Review policy is applied and status evidence matches the status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #437 (plan and implementation together), merged `957b3ab9` | ☑ |
| Implementation completed | `0a9a823c` (final PR head; feature `6f03e87d`, review fix `0ffed487`) | ☑ |
| Verification results | `03` → Results (merged master backend 201/2861; PR head 201/2859; real-PG 7/7; frontend 72/699; typecheck/build clean; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Hide the action while a rotate is already pending from the main button | self | UX | follow-up | open |
| D2 | Scope the self-heal clear to the ciphertext read so a concurrent rotation is not clobbered | post-merge review | Data integrity | fg-108 (#439) | in review (fg-108 #439) |
| D3 | Return the one-time secret even when the self-heal clear fails | post-merge review | Reliability | fg-108 (#439) | in review (fg-108 #439) |

## Decisions needed from the user

*None.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
