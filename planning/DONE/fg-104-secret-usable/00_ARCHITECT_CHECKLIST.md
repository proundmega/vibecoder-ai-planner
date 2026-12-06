---
id: "fg-104"
title: "Surface an Unusable Stored Webhook Secret"
status: done
priority: "P3"
effort: "Small"
scope: "Both"
template: full
risk: "medium"
created: "2026-12-05"
updated: "2026-12-05"
pr: 431
branch: "feat/fg-104-secret-usable"
depends_on: ["fg-93", "fg-95"]
---

# 00 — Surface an Unusable Stored Webhook Secret (fg-104)

> **Full suite.** Requirements live in `01`, design in `02`, verification and
> results in `03`. Cross-layer: additive API field, generated client and card.

## Why this ticket exists

`fg-93`/`fg-95` hide the previous-secret expiry when the stored ciphertexts
cannot be decrypted, but the card still looks healthy while every delivery is
rejected. This closes `fg-93` D1 / `fg-95` D1 by exposing
`currentSecretUsable` and `previousSecretUsable` and warning the owner to rotate.

## Readiness gate (before implementation)

- [x] `01` has numbered requirements with testable acceptance statements.
- [x] `01` has assumptions/change impact; `02` has the current-state audit,
      design, failure modes and security sections.
- [x] `03` maps every requirement to a test; tests carry the requirement ID.
- [x] Deferred register is complete; `fg-93` D1 and `fg-95` D1 are linked.
- [x] Review policy is applied and status evidence matches the status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #431, merged `f357f7c4` | ☑ |
| Implementation merged | `f357f7c4` (head `1d044f8f`) | ☑ |
| Verification results | `03` → Results (backend 201/2859 at the merge; real-PG rotation 7/7; frontend 72/697; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Offer the rotate action directly inside the warning row | self | UX | fg-107 (#437) | done (#437) |
| D2 | Distinguish "absent" from "unusable" in the API so consumers do not read `currentSecretUsable: false` as corruption | fg-104 closeout | API | fg-107 (#437) | done (#437) |
| D3 | Suppress the previous warning once the grace expires; it reflects decryptability only, not grace state | fg-104 closeout | UX | follow-up | open |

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
