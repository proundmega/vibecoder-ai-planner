# 01 — Requirement (fg-92)

> **Owns:** problem, goals, requirements, assumptions and change impact.
> **Not here:** design (`02`), verification (`03`), status/deferrals (`00`).

## Problem

The webhook read/rotate responses are typed only by a description. Generated
clients therefore return `any`, so a consumer cannot see `previousSecretExpiresAt`
without copying the manual frontend type. `fg-89` D2 tracks this gap.

## Goals

1. Describe both payloads with component schemas that match the service output.
2. Reference the schemas from the 200 responses so codegen emits typed models.
3. Keep the runtime payload unchanged.

## Non-goals

- Changing the response shape, adding/removing fields or marking the wrapper
  required; D2 tracks the wrapper.
- Replacing the manual `frontend/src/api/git.ts` normalization.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | The service responses are stable and fully enumerated by their keys. | The schema would drift from the payload. | The contract test compares schema keys with the actual service output. | open |
| A2 | The generated client is a tracked artifact, not built at runtime. | Regeneration would not be part of the diff. | `frontend/src/api/generated/` is committed; the PR shows the regenerated diff. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `GitWebhookInfo` matches the read payload: `provider`, `configured`, `webhookUrl`, `createdAt`, `previousSecretExpiresAt`; the expiry is a nullable date-time and no snake_case field is documented. | A test compares the schema keys with the service output and asserts the expiry type and absence of snake_case keys. |
| FR2 | `GitWebhookSecret` matches the rotate payload (the read fields minus `configured`, plus `secret`), and both routes reference their schema from the 200 `data`. | A test compares the rotate keys and asserts both route refs are `#/components/schemas/GitWebhookInfo` / `GitWebhookSecret`. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | The runtime responses and wrappers are unchanged, the read schema carries no secret material, and the tracked spec/client are reproducible from the JSDoc. | Existing webhook tests pass; the read payload has no `secret`/ciphertext; regenerating produces no extra diff. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | 200 `data` schemas added; payloads unchanged | `backend/src/api/git.js`, `openapi-generated.json` |
| Database/migrations | None | n/a |
| Frontend | Regenerated `GitService`/models gain the two types | `frontend/src/api/generated/` |
| Agent/harness | None | n/a |
| Permissions/auth | Unchanged | controller |
| Background jobs/external calls | None | n/a |
| Downstream tickets | Closes `fg-89` D2 | `00` deferred |
| Rollback | Revert and regenerate; no runtime impact | git revert |

## Out of scope

- Wrapper requiredness (D2) and the CI drift check (D1).

## Dependencies

- Depends on: `fg-89` (field), `fg-90` (guard semantics).
- Blocks: none.
