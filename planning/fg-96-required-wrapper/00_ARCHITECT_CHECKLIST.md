---
id: "fg-96"
title: "Required Success/Data Wrapper for Webhook Responses"
status: in_review
priority: "P3"
effort: "Small"
scope: "Both"
template: full
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 412
branch: "feat/fg-96-required-wrapper"
depends_on: ["fg-92"]
---

# 00 — Required Success/Data Wrapper (fg-96)

> **Full suite.** Requirements live in `01`, design in `02`, verification and
> results in `03`. Cross-layer because the tracked generated client is
> regenerated from the backend spec.

## Why this ticket exists

`fg-92` typed the webhook payloads, but the generated methods still return
`{ success?: boolean; data?: GitWebhookInfo }`. Every 200 response is wrapped by
`send()`, so callers should not have to unwrap an optional. This closes
`fg-92` D2 for the two webhook routes.

## Readiness gate (before implementation)

- [x] `01` has numbered requirements with testable acceptance statements.
- [x] `01` has assumptions/change impact; `02` has the current-state audit,
      design, failure modes and security sections.
- [x] `03` maps every requirement to a test; tests carry the requirement ID.
- [x] Deferred register is complete; `fg-92` D2 is linked.
- [x] Review policy is applied and status evidence matches the status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `5807cd56` (#412, pending merge) | ☑ |
| Verification results | `03` → Results (backend 200/2836; frontend 72/692; typecheck clean; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Mark the wrapper required across the remaining routes so generated clients are consistent | self | Developer experience | follow-up | open |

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
