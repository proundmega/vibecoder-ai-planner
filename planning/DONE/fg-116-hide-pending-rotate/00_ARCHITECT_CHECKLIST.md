---
id: "fg-116"
title: "Hide the Warning Rotate Action While a Rotation Is Pending"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-06"
updated: "2026-12-06"
pr: 455
branch: "feat/fg-116-hide-pending-rotate"
depends_on: ["fg-107"]
---

# 00 — Hide the Warning Rotate Action While a Rotation Is Pending (fg-116)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-107` added a warning action that rotates an unusable webhook secret. Both
the warning action and the main button call the same `rotate()`, so while a
rotation is in flight the warning action is only disabled. `fg-107` D1 asks to
hide it instead: the main button already shows `Rotating…`, and keeping a
second pending control visible invites a duplicate click. This ticket hides the
warning action whenever `rotating` is true.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | While a rotation is pending from either the warning action or the main button, `webhook-rotate-unusable` is not rendered; the main button stays visible, disabled and labelled `Rotating…`. | Two component tests start a pending rotation from each entry point and assert the warning action is absent while the main button is disabled with the pending label. |
| FR2 | When idle, the warning action still renders for an unusable current or previous secret, and clicking it still rotates the secret exactly once. | The existing warning-visibility and rotate-from-warning tests pass unchanged. |
| NFR1 | No API, backend, route or state-shape change; secret display/copy, failure handling and delivery polling are unchanged. | The full frontend suite and typecheck pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `rotating` is the single in-flight flag for both entry points. | One entry point could leave the other visible. | Both buttons call the same `rotate()`; the pending tests cover each one. |
| A2 | Hiding is preferable to disabling because the main button already communicates the pending state. | A user could think the warning disappeared permanently. | The warning returns when the rotation settles and the secret is still unusable. |
| A3 | The warning action does not need its own pending label once hidden. | A screen reader could miss the state change. | The main button remains the announced pending control; an aria-live follow-up is deferred. |

## Change impact

One Vue template condition in `WebhookSettingsCard.vue` and its component tests.
No API, backend, database, route or agent-boundary change.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #455 (plan and implementation together), merged `d9eadc68` | ☑ |
| Implementation completed | `62159e19` (feature commit; final head `ac3f2f96`) | ☑ |
| Verification results | `03` → Results (frontend 72/700; targeted 51; typecheck 0; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Announce the warning-action hide/show transition through an aria-live region | self | Accessibility | follow-up | open |
| D2 | Animate the warning action out instead of removing it immediately | self | UX | follow-up | open |

## Decisions needed from the user

*None; hiding the duplicate pending action is the requested behavior.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
