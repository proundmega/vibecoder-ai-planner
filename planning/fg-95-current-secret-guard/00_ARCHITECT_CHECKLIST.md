---
id: "fg-95"
title: "Current-Secret Guard for the Previous Expiry"
status: in_review
priority: "P3"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-05"
updated: "2026-12-05"
pr: 411
branch: "feat/fg-95-current-secret-guard"
depends_on: ["fg-93"]
---

# 00 — Current-Secret Guard for the Previous Expiry (fg-95)

> Light suite: one backend guard plus unit and real-PG tests; no API shape,
> DB migration, auth, permission or agent-boundary change.

## Why this ticket exists

The receiver decrypts the current secret before it considers the previous one,
so a missing or corrupt current ciphertext rejects every delivery. The read and
rotate responses still advertise a previous-secret expiry in that state. This
closes `fg-93` D2 and makes the card match the receiver.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The read reports `previousSecretExpiresAt` only when the current ciphertext is present and decrypts, in addition to the existing grace/presence/future/previous-decrypt checks. | A valid previous grace with a missing or corrupt current reads `null`; a valid current still returns the timestamp. |
| FR2 | The rotate response applies the same current-secret guard to the `RETURNING` row. | A rotate row with a corrupt current returns `null`. |
| NFR1 | No secret material is exposed; consistent rows are unchanged and at most two decrypts run per response. | Existing read/rotate assertions pass; responses keep the same keys; only an active grace pays the extra decrypt. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The receiver always requires a decryptable current secret before the previous branch. | The guard would hide a usable grace. | `GitWebhookService` decrypts the current secret and throws `WEBHOOK_UNAUTHORIZED` on failure. |
| A2 | Two AES-256-GCM decrypts per settings response are acceptable. | Read latency would grow. | Only while a grace is active; secrets are 64 characters. |

## Change impact

`n/a` — backend-only defensive mapping; no API shape, DB schema, auth,
permission, migration, job or deployment change.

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
| Plan merged | This PR (plan and implementation together) | ☐ |
| Implementation completed | `eeffe610`, review tests `c19ac86b` (#411, pending merge) | ☑ |
| Verification results | `03` → Results (backend 200/2836; real-PG rotation 7/7; frontend 72/692; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Surface current-secret health in the settings response/card instead of only hiding the expiry | self | UX | follow-up | open |

## Decisions needed from the user

*None.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
