# 01 — Requirement (fg-107)

> **Owns:** problem, goals, requirements, assumptions and change impact.
> **Not here:** design (`02`), verification (`03`), status/deferrals (`00`).

## Problem

The `fg-104` warning is informative but not actionable, and its
`currentSecretUsable: false` conflates “no secret stored” with “secret corrupt”.
API consumers cannot tell absence from breakage, and the owner must scroll to
the general button to fix it.

## Goals

1. Make the current usability signal nullable so absence is explicit.
2. Offer a rotate action where the warnings appear.
3. Keep the payload and existing fields compatible.

## Non-goals

- A grace-aware previous warning (fg-104 D3).
- Rotating from the delivery list or other surfaces.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `currentSecretUsable` was added days ago and no client depends on `false` for absence. | A consumer would need a compatibility note. | The field is unreleased; older clients ignore null. | open |
| A2 | A successful rotate returns a usable current and clears an undecryptable previous, so both warnings go away. | The action would appear to do nothing. | Rotate drops a previous ciphertext that cannot decrypt; unit and real-PG tests assert the cleared state. | open |
| A3 | Reusing the existing rotate handler keeps the error path and request sequencing. | Duplicate logic or races. | The action calls the same `rotate()` used by the main button. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `currentSecretUsable` is `null` when no current secret is stored, `false` when present but undecryptable and `true` when usable; the schemas and generated client are nullable. | Missing current → `null`; corrupt → `false`; valid → `true`; contract test compares schema keys. |
| FR2 | A single rotate action appears when either usability warning is visible; activating it rotates and the warnings disappear with the refreshed payload. | Warning states → action present; click → `rotateWebhookSecret` called and the warning gone. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | No secret material is exposed, existing fields keep their contract, and the action is disabled while rotating. | Payloads keep the same keys; existing tests pass; the button binds to `rotating`. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | `currentSecretUsable` becomes nullable | `openapi-spec.js`, generated spec |
| Database/migrations | None | n/a |
| Frontend | One action row and the regenerated models | card, generated client |
| Agent/harness | None | n/a |
| Permissions/auth | Unchanged | controller |
| Background jobs/external calls | None | n/a |
| Downstream tickets | Closes `fg-104` D1/D2 | `00` deferred |
| Rollback | Revert; nullable is additive | git revert |

## Out of scope

- Grace-aware warning suppression (fg-104 D3).

## Dependencies

- Depends on: `fg-104` (usability flags and warnings).
- Blocks: none.
