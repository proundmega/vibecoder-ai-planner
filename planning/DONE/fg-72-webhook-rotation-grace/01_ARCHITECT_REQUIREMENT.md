# 01 — Requirements (fg-72)

> Status, evidence, deferred scope and decisions live in
> `00_ARCHITECT_CHECKLIST.md`; the design lives in `02`; the work order and
> verification matrix live in `03`.

## Problem

Rotating a webhook secret replaces the stored secret immediately. A provider
that has not yet received the new secret keeps signing with the old one, so
those deliveries fail verification until the provider-side update propagates.
Operators need a short, bounded overlap so a rotation does not drop reviews or
merges.

## Goals

- Keep the previous encrypted secret for a configurable grace window.
- Accept a valid old-secret delivery only while that window is active.
- Keep the current secret authoritative and preserve the existing 401/no-row
  behaviour when neither secret verifies.
- Avoid API, frontend and contract changes in the first slice.

## Non-goals

- Multiple old-secret generations (D1).
- Per-project windows (D2).
- Exposing the previous expiry in the UI/API (D3).
- A cleanup job for expired previous secrets (D4).

## Requirements

| ID | Requirement | Acceptance statement |
|---|---|---|
| FR1 | Rotation keeps a previous secret for a bounded window. | `GIT_WEBHOOK_SECRET_GRACE_SECONDS` defaults to 86400, is forwarded by the Compose API service, validated as a non-negative integer and clamped to 30 days; rotation moves the current encrypted secret to the previous column, sets the expiry from the API clock, returns the new secret once, and `0` clears the previous secret (no grace). |
| FR2 | The receiver accepts the previous secret only during the grace. | A valid delivery signed with the previous secret is accepted while the expiry is in the future; after expiry, with no expiry, or with `0` grace it is rejected with 401 and writes no delivery row; the current secret is always tried first. |
| FR3 | Rotation remains single-generation and one-time. | A second rotation before expiry replaces the previous secret with the current one and resets the expiry; only the immediately previous generation is accepted; the read endpoint never returns either secret. |
| FR4 | The schema and environment are explicit and reversible. | Migration 075 adds `webhook_previous_secret_encrypted` and `webhook_previous_secret_expires_at` with a rollback that drops them; 075 is registered after 074; `GIT_WEBHOOK_SECRET_GRACE_SECONDS` is in env validation. |
| NFR1 | The previous secret is protected at rest and in transit. | The previous value is encrypted with the same `encrypt`/`decrypt` path, never logged, never returned by the read/rotate response, and never placed in a notification or delivery row. |
| NFR2 | The fallback cannot weaken signature enforcement. | The previous secret is tried only after the current secret fails and only when the stored expiry is in the future; both failures produce the existing 401 `WEBHOOK_UNAUTHORIZED` with no delivery row, so idempotency/audit behaviour is unchanged. |
| NFR3 | The grace is bounded and self-healing. | The window comes from one deployment setting; an expired previous secret is ignored without a cleanup job and is overwritten on the next rotation; the current secret never expires. |
| NFR4 | The change is testable across layers. | Unit tests cover rotation SQL/default/0 and receiver fallback/expiry/no-row; real-DB tests cover rotation + old-secret acceptance/expiry rejection and migration 075 apply/rollback; env validation covers default/0/negative. |

## Acceptance criteria

1. Rotating with the default keeps the old secret and an expiry roughly 24h
   ahead; the new secret verifies immediately.
2. An old-secret delivery is accepted inside the window and rejected with 401
   after the expiry, with no delivery row in either rejection case.
3. A second rotation replaces the previous generation; the first generation is
   no longer accepted.
4. `GIT_WEBHOOK_SECRET_GRACE_SECONDS=0` clears the previous secret and the old
   key is rejected immediately.
5. Migration 075 applies and rolls back cleanly.
6. Backend unit, lint, targeted real-DB tests and the full integration suite
   pass; `node planning/check-planning.js` passes.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | One previous generation covers provider propagation during a rotation. | A second rotation before the provider updates would drop the oldest key. | `00` decision 2; only the immediate previous secret is stored. |
| A2 | A 24h default is long enough for propagation and short enough to bound exposure. | Too short drops deliveries; too long keeps an old key usable. | `00` decision 1; `0` disables, operators can tune. |
| A3 | The API clock is the authority for the expiry. | Provider clock skew does not matter because the API sets and checks the local expiry. | `webhook_previous_secret_expires_at` is written by the API and compared to `Date.now()`. |
| A4 | PostgreSQL `SET` expressions see the pre-update row, so the previous column can copy the current secret in one statement. | The old secret could be overwritten before it is copied. | PostgreSQL UPDATE semantics; the rotation test asserts both columns. |
| A5 | Hiding the grace from the API/UI is acceptable for the first slice. | Operators cannot see the expiry in the card. | `00` decision 3; D3 tracks visibility. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API | None; the rotate/read response shapes are unchanged | `GitProjectService.rotateWebhookSecret`/`getWebhookInfo` |
| DB | Migration 075 adds two nullable columns; rollback drops them; no backfill | `backend/src/migrations/075_*` |
| Auth/permissions | Unchanged; rotation remains owner/super-admin only | `gitController.rotateWebhookSecret` |
| Frontend | None; the fg-64 card keeps its current fields | `00` decision 3 |
| Jobs/deployment | `docker-compose.yml` forwards `GIT_WEBHOOK_SECRET_GRACE_SECONDS` (default 86400); `.env.example`/README document it and `0`; env validation covers default/zero/negative. Expired previous secrets are ignored and overwritten on rotation. | `02` failure modes, `gitWebhookComposeWiring.test.js` |
| Security | The previous secret is encrypted and never exposed; verification remains timing-safe through the provider helpers | `02` security |
| Downstream | `fg-63` D5 is resolved; the `fg-64` slice B (#342) one-time reveal is unchanged; no new delivery/audit fields | `00` relationship |
| Rollback | Set grace `0` to invalidate the previous secret immediately, or revert the service; migration rollback drops the columns | `02` rollout |

## Out of scope

The deferred register in `00` owns multiple generations, per-project windows,
UI/API visibility and expired-secret cleanup.
