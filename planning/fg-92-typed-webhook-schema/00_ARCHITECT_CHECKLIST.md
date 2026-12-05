---
id: "fg-92"
title: "Typed Webhook Responses in the OpenAPI Spec"
status: in_review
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
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `ad23242d`, review tests `abaef58a` (#407, pending merge) | ☑ |
| Verification results | `03` → Results (backend 200/2834; frontend 72/692; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Add a CI check that regenerating the spec/client produces no diff | self | Developer experience | follow-up | open |
| D2 | Mark the `success`/`data` wrapper required so generated clients do not return optional data | self | Developer experience | follow-up | open |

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
