---
id: "fg-89"
title: "Webhook Previous-Secret Expiry"
status: in_review
priority: "P2"
effort: "Small"
scope: "Both"
template: light
risk: "medium"
created: "2026-12-03"
updated: "2026-12-03"
pr: 399
branch: "feat/fg-89-previous-expiry"
depends_on: ["fg-72"]
---

# 00 — Webhook Previous-Secret Expiry (fg-89)

> Light suite: one additive API field and its settings-card label; no DB
> migration, auth, permission or agent-boundary change.

## Why this ticket exists

`fg-72` keeps the previous webhook secret for a bounded grace window, but the
owner cannot see when that window ends. The API exposes only the current
secret's creation time. This ticket surfaces the previous-secret expiry in the
webhook read/rotate responses and the settings card (`fg-72` D3).

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The webhook read returns `previousSecretExpiresAt` only while a previous secret is still within its grace window; it is `null` when there is none or it has expired. | Unit read with a future, past and missing expiry returns the future timestamp, then `null`, then `null`; the integration read after rotation returns the new grace expiry. |
| FR2 | The rotate response reports the previous-secret expiry when an old secret is retained, and `null` when grace is `0` or no old secret exists. | A rotate with grace > 0 and an existing secret returns a future `previousSecretExpiresAt`; grace `0` returns `null`. |
| FR3 | The settings card shows “Previous secret expires <UTC date>” only when the field is present. | A configured card with a future expiry renders the row; without one the row is absent. |
| NFR1 | The previous secret itself is never returned, and the existing `configured`/`webhookUrl`/`createdAt` contract is unchanged. | Responses contain `previousSecretExpiresAt` but no `previousSecret`; existing card/route assertions still pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The expiry is safe to expose; it contains no secret material. | A different redaction rule would apply. | Only a timestamp is added; the ciphertext stays server-side. |
| A2 | An expired timestamp is hidden even before the daily cleanup clears it. | The UI could show a stale grace. | The read filters timestamps at or before `now`. |

## Change impact

`n/a` — additive response field and card label. No DB schema, auth, permission,
migration, job or deployment-shape change. Risk is `medium` because a public
response shape grows, but the change is additive.

## Readiness gate (before implementation)

- [x] Scope is understood and the root cause is the missing expiry field.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API-breaking, database, auth, migration or agent-boundary change.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `8e83855d` (#399, pending merge) | ☑ |
| Verification results | `03` → Results (backend 199/2827; frontend 72/691; real-PG rotation 5/5; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Show a countdown/“expires in” label instead of an absolute UTC time | self | UX | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
