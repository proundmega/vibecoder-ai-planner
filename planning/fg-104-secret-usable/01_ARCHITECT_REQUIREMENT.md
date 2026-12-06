# 01 — Requirement (fg-104)

> **Owns:** problem, goals, requirements, assumptions and change impact.
> **Not here:** design (`02`), verification (`03`), status/deferrals (`00`).

## Problem

A stored current secret that cannot be decrypted rejects every delivery, but
the settings card still shows "Configured". The owner has no signal that the
only fix is a rotation. `fg-93` D1 and `fg-95` D1 track this.

## Goals

1. Report whether the stored current and previous secrets can be decrypted.
2. Warn in the card when either cannot, without exposing secret material.
3. Keep older backends/frontends compatible.

## Non-goals

- Detecting a decryptable but signature-invalid secret (needs a payload).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | An older backend omits the field, and the card must stay silent then. | A missing field could warn falsely. | Normalizer maps absence to `null`; the card warns only on `false`. | open |
| A2 | At most two decrypts per response (current and previous) are acceptable. | Read latency grows. | Each stored secret is decrypted once; the expiry checks use the booleans and add no decrypt. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The read and rotate responses include `currentSecretUsable` (true only when the current ciphertext is present and decrypts) and `previousSecretUsable` (`null` when no previous is stored, otherwise its decryptability); the schemas and generated client expose both. | Missing/corrupt current → `false`; no previous → `null`; corrupt previous → `false`; valid → `true`; contract test compares schema keys. |
| FR2 | The settings card warns when configured and either usability flag is `false`, and stays silent for `true`, `null` or an older payload. | One warning row per unusable secret; none for usable/absent/unconfigured. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | No secret material is exposed, existing fields keep their contract, and the warning is plain text. | Responses keep the same keys plus a boolean; read/rotate tests pass; no ciphertext in the payload or card. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Additive boolean on both webhook responses | `backend/src/api/git.js`, `openapi-generated.json` |
| Database/migrations | None | n/a |
| Frontend | Type/normalization and one warning row; regenerated models | `frontend/src/api/git.ts`, card, generated client |
| Agent/harness | None | n/a |
| Permissions/auth | Unchanged | controller |
| Background jobs/external calls | None | n/a |
| Downstream tickets | Closes `fg-93` D1 / `fg-95` D1 | `00` deferred |
| Rollback | Revert; older clients ignore the field | git revert |

## Out of scope

- Previous-secret usability (D2) and an inline rotate action (D1).

## Dependencies

- Depends on: `fg-93` (decryptability guard), `fg-95` (current-secret guard).
- Blocks: none.
