---
id: "fg-89"
title: "Webhook Previous-Secret Expiry"
status: in_review
priority: "P2"
effort: "Small"
scope: "Both"
template: full
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 399
branch: "feat/fg-89-previous-expiry"
depends_on: ["fg-72"]
---

# 00 — Webhook Previous-Secret Expiry (fg-89)

> **Full suite.** Requirements live in `01`, design in `02`, verification and
> results in `03`. This file owns status, gates, deferred scope and decisions.

## Why this ticket exists

`fg-72` keeps the previous webhook secret for a bounded grace window, but the
owner cannot see when that window ends. The API exposes only the current
secret's creation time. This ticket surfaces the previous-secret expiry in the
read/rotate responses and the settings card (`fg-72` D3).

## Readiness gate (before implementation)

- [x] `01` has numbered requirements with testable acceptance statements.
- [x] `01` has assumptions/change impact; `02` has the current-state audit,
      design, failure modes and security sections for medium risk.
- [x] `03` maps every requirement to a test; tests carry the requirement ID.
- [x] Deferred register and decisions are complete; `fg-72` D3 is linked.
- [x] Review policy is applied and status evidence matches `in_review`.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation merged | `8e83855d` (#399, pending merge) | ☑ |
| Verification results | `03` → Results (backend 199/2827; frontend 72/692; real-PG rotation 5/5; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Show a countdown/“expires in” label instead of an absolute UTC time | self | UX | follow-up | open |

## Decisions needed from the user

*No decisions require user input; the field is additive and follows the
existing webhook response shape.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
