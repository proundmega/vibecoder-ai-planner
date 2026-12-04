# 01 — Requirement (fg-89)

> **Owns:** problem, goals, requirements, assumptions and change impact.
> **Not here:** design (`02`), verification (`03`), status/deferrals (`00`).

## Problem

The webhook settings card shows when the current secret was created, but not
whether a previous secret is still accepted. The owner cannot tell when the
grace window closes, so a provider still using the old secret appears healthy
until deliveries start failing.

## Goals

1. Return the previous-secret expiry while the previous secret is actually
   accepted.
2. Show that expiry in the settings card.
3. Keep the previous secret itself server-side.

## Non-goals

- Multiple previous generations or per-project grace windows.
- A live countdown; D1 tracks that.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | The expiry is safe to expose; it carries no secret material. | A redaction rule would be needed. | Only a timestamp is added. | open |
| A2 | Grace `0` is an immediate kill switch even with a stored future expiry. | The UI could advertise a revoked secret. | Unit read + integration grace-0 assertions. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The read returns `previousSecretExpiresAt` only while grace is enabled, a previous secret exists and its expiry is in the future; otherwise `null`. | Future → timestamp; past, missing or grace `0` → `null`. |
| FR2 | The rotate response reports the retained previous expiry when an old secret is kept, and `null` for grace `0` or no old secret. | Grace > 0 → future value; grace `0` → `null`. |
| FR3 | The settings card shows “Previous secret expires <UTC date>” only when the field is present. | Field present → row with UTC date; absent → no row. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | The previous secret itself is never returned; existing response fields stay unchanged and dates are UTC-formatted. | Responses have no `previousSecret`; `configured`/`webhookUrl`/`createdAt` unchanged; card output is UTC. |

## In scope

- Backend read/rotate service and route docs.
- Frontend API normalization and settings-card row.
- Unit, real-PG and component tests.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Additive nullable `previousSecretExpiresAt` on read/rotate; no new route | `backend/src/api/git.js`, generated spec |
| Database/migrations | None; reuses `fg-72` columns | `project_repos` |
| Frontend | API client type/normalization; one card row | `frontend/src/api/git.ts`, card |
| Agent/harness | None | n/a |
| Permissions/auth | Unchanged owner/super-admin gate | controller |
| Background jobs/external calls | None; no extra query/provider call | service |
| Downstream tickets | Closes `fg-72` D3 | `00` deferred |
| Rollback | Revert the change; additive field is ignored by older clients | git revert |

## Out of scope

- A countdown/relative label — see `00` D1.

## Dependencies

- Depends on: `fg-72` (grace columns and receiver behaviour).
- Blocks: none.
