# 01 — Requirement (fg-96)

> **Owns:** problem, goals, requirements, assumptions and change impact.
> **Not here:** design (`02`), verification (`03`), status/deferrals (`00`).

## Problem

The webhook read/rotate 200 schemas describe `success` and `data` as optional,
so `openapi-typescript-codegen` emits `{ success?: boolean; data?: GitWebhookInfo }`.
The route always returns both through `send()`, so consumers unwrap unnecessarily
and can mistake a valid payload for a missing one. `fg-92` D2 tracks this.

## Goals

1. Declare `success` and `data` required on both webhook 200 responses.
2. Regenerate the tracked client so both methods return non-optional fields.
3. Keep the runtime payload unchanged.

## Non-goals

- Changing every route's wrapper; D1 tracks the repo-wide cleanup.
- Runtime response validation in the client.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Every 200 from these routes is wrapped by `send()` as `{ success, data }`. | A required field could be absent at runtime. | Controller `send()` used by both handlers; contract test. | open |
| A2 | Scoping to the two webhook routes is acceptable while other routes stay optional. | Inconsistent generated types across services. | Documented D1; no behavior change. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Both webhook 200 response schemas declare `success` and `data` as required, and the regenerated client returns them non-optionally. | A spec test asserts `required` equals `['data','success']` for both routes; the generated `GitService` diff shows `success: boolean; data: GitWebhookInfo` / `GitWebhookSecret`. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Runtime responses, auth, errors and both payload shapes are unchanged; only the description artifact and generated types change; the tracked spec stays reproducible. | Existing webhook tests pass; regeneration produces no extra diff; the spec-parity test remains green. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Wrapper described as required on two routes; payloads unchanged | `backend/src/api/git.js`, `openapi-generated.json` |
| Database/migrations | None | n/a |
| Frontend | Regenerated `GitService` return types | `frontend/src/api/generated/` |
| Agent/harness | None | n/a |
| Permissions/auth | Unchanged | controller |
| Background jobs/external calls | None | n/a |
| Downstream tickets | Closes `fg-92` D2 | `00` deferred |
| Rollback | Revert and regenerate; no runtime impact | git revert |

## Out of scope

- Repo-wide wrapper requiredness (D1).

## Dependencies

- Depends on: `fg-92` (typed webhook payloads).
- Blocks: none.
