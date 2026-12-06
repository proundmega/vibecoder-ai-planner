---
id: "fg-108"
title: "Harden the Webhook Self-Heal Write"
status: done
priority: "P3"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-06"
updated: "2026-12-06"
pr: 439
branch: "feat/fg-108-self-heal"
depends_on: ["fg-107"]
---

# 00 — Harden the Webhook Self-Heal Write (fg-108)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

The `fg-107` review found two non-blocking defects in the rotate self-heal:
the clear `UPDATE` matched only `id`, so a concurrent rotation's fresh previous
ciphertext could be clobbered, and a failed clear made the request 500 after the
rotation had committed, so the operator never saw the new one-time secret.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The self-heal `UPDATE` matches the exact ciphertext read (`WHERE id = $1 AND webhook_previous_secret_encrypted = $2`) and only resets the returned row when it matched; a concurrent rotation's previous value is untouched. | The unit test asserts the scoped SQL/params and that `rowCount: 0` leaves the response state unchanged. |
| FR2 | A failed self-heal `UPDATE` does not fail the rotation: the response still returns the one-time secret with a truthful `previousSecretUsable: false`, and the failure is logged. | The unit test rejects the clear query and asserts the secret, the warning state and `logger.warn`. |
| NFR1 | The successful self-heal and the rest of `rotateWebhookSecret` / `getWebhookInfo` are unchanged. | Existing unit tests and the real-PG grace suite pass unchanged. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `pg` returns `rowCount` for an `UPDATE`. | The `rowCount` guard would always skip the local reset. | The real-PG suite still sees the cleared row after rotate. |
| A2 | Best-effort cleanup is safer than a rollback, because the new secret is shown only once and a 500 would lose it. | A stale warning would remain until the next rotate. | The response keeps the secret and the truthful warning; the next rotate retries. |
| A3 | Logging the project/provider and error message exposes no secret material. | A log leak. | The message contains no ciphertext or secret. |

## Change impact

`GitProjectService.rotateWebhookSecret` and its unit tests. No API contract, DB
schema, migration, frontend, permission or agent-boundary change.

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
| Plan merged | #439 (plan and implementation together), merged `62a6334c` | ☑ |
| Implementation completed | `34ca19d3` (final PR head; feature `141f7fb1`, review/index docs on top) | ☑ |
| Verification results | `03` → Results (merged master backend 201/2869; PR head 201/2863; real-PG 7/7; lint 0 errors) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Wrap rotation and the self-heal in one transaction if all-or-nothing becomes a requirement | fg-107 review | Data integrity | follow-up | open |
| D2 | On a `rowCount: 0` self-heal race, re-read and report the concurrent previous instead of the read snapshot | post-merge review | Data integrity | follow-up | open |

## Decisions needed from the user

*None; best-effort cleanup keeps the one-time secret deliverable.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
