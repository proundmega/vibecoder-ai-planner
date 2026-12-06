---
id: "fg-104"
title: "Surface an Unusable Stored Webhook Secret"
status: in_review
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
`currentSecretUsable` and warning the owner to rotate.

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
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `b0fcae97` (#431, pending merge) | ☑ |
| Verification results | `03` → Results (backend 201/2856; frontend 72/695; typecheck/build clean; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Offer the rotate action directly inside the warning row | self | UX | follow-up | open |
| D2 | Expose previous-secret usability separately from its expiry | self | UX | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
