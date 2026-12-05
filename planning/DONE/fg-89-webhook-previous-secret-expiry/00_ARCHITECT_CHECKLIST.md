---
id: "fg-89"
title: "Webhook Previous-Secret Expiry"
status: done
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
- [x] Review policy is applied and status evidence matches `done`.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #399, merged `21a031fe` | ☑ |
| Implementation merged | Merged head `1b6761c3` | ☑ |
| Verification results | `03` → Results (backend 199/2829 at the merge commit; frontend 72/692; real-PG rotation 5/5; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Show a countdown/“expires in” label instead of an absolute UTC time | self | UX | follow-up | open |
| D2 | Add a typed OpenAPI WebhookInfo response schema so generated clients expose `previousSecretExpiresAt` (descriptions alone do not) | fg-89 review | Developer experience | fg-92 | done (fg-92 #407, `06043886`) |

## Decisions needed from the user

*No decisions require user input; the field is additive and follows the
existing webhook response shape.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
