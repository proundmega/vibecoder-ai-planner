---
id: "fg-100"
title: "Serialize the Delivery Badge Apply with a Live Poll"
status: done
priority: "P2"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 417
branch: "feat/fg-100-badge-apply-serialized"
depends_on: ["fg-80"]
---

# 00 — Serialize the Delivery Badge Apply with a Live Poll (fg-100)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

The off-screen badge reloads from the newest row when applied, while the live
tail can still be polling. If a poll starts after the apply request and returns
a newer row, the older apply response can land last and replace the list for one
tick, dropping the newer row until the next poll. `fg-80` D2 asks to serialize
the two.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | An apply waits for an in-flight poll to settle before reloading, and a poll does not start while an apply is in flight, so neither response can overwrite a newer row from the other. | A test holds a poll open, clicks the badge, asserts no reload request is sent until the poll resolves, then asserts the applied list contains the poll's newer row and the badge is cleared. |
| NFR1 | Badge counting/capping, apply failure behavior, filter changes, retry and the visible-list path are unchanged. | The existing `fg-80` webhook-settings tests pass unchanged. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The apply path is the only user action that replaces the list from the top while live is on. | Another reload could still race. | Filter changes and Retry already bump `deliverySeq`; the test covers the badge path. |
| A2 | Waiting one poll cycle is acceptable for the apply click. | A slow poll would delay the apply. | The poll is bounded by the API call; the badge stays until the reload succeeds. |

## Change impact

`n/a` — one guard and one awaited promise in `WebhookSettingsCard.vue`, plus a
regression test. No API, DB, backend, permission or deployment-shape change.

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
| Plan merged | #417 (plan and implementation together), merged `4c0ab672` | ☑ |
| Implementation completed | `2ac1ab10` (feature commit; final head `87d9422d`) | ☑ |
| Verification results | `03` → Results (frontend 72/693; typecheck clean; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Use an IntersectionObserver instead of reading the rect on each poll | fg-80 D1 | Performance | follow-up | open |

## Decisions needed from the user

*None; waiting for an in-flight poll is the serialization `fg-80` D2 asked for.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
