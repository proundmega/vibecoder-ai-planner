---
id: "fg-92"
title: "Typed Webhook Responses in the OpenAPI Spec"
status: done
priority: "P3"
effort: "Small"
scope: "Both"
template: full
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 407
branch: "feat/fg-92-typed-webhook-schema"
depends_on: ["fg-89", "fg-90"]
---

# 00 — Typed Webhook Responses in the OpenAPI Spec (fg-92)

> **Full suite.** Requirements live in `01`, design in `02`, verification and
> results in `03`. Cross-layer because the tracked generated client is
> regenerated from the backend spec.

## Why this ticket exists

`fg-89` added `previousSecretExpiresAt` but documented it only in prose, so the
generated client still returned `any` for both webhook reads (`fg-89` D2). This
ticket adds `GitWebhookInfo`/`GitWebhookSecret` schemas, references them from
the routes and regenerates the tracked client.

## Readiness gate (before implementation)

- [x] `01` has numbered requirements with testable acceptance statements.
- [x] `01` has assumptions/change impact; `02` has the current-state audit,
      design, failure modes and security sections.
- [x] `03` maps every requirement to a test; tests carry the requirement ID.
- [x] Deferred register is complete; `fg-89` D2 is linked.
- [x] Review policy is applied and status evidence matches the status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #407, merged `06043886` | ☑ |
| Implementation merged | `06043886` (head `fb1c7521`) | ☑ |
| Verification results | `03` → Results (backend 200/2834; frontend 72/692; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Add a CI check that regenerating the spec/client produces no diff | self | Developer experience | fg-98 | done (fg-98 #414, `515bd75d`) |
| D2 | Mark the `success`/`data` wrapper required so generated clients do not return optional data | self | Developer experience | fg-96 | done (fg-96 #412, `d6699377`) |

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
