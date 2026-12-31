# 01 — Requirement (fg-169)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

`RepoProfileService` records `repo_profile_events` after `COMMIT` through a
best-effort helper that catches and warns on failure. If the event insert fails,
the profile change is already committed; if a later step fails after a partial
write, an event can exist without its mutation. The table also has cascading
foreign keys that rewrite or delete events, no append-only trigger and no
retention policy, so profile lifecycle history is not authoritative.

## Goals

1. Couple every profile lifecycle event (create, update, activate, reactivate,
   retire) to the profile mutation transaction so committed changes always have
   an event and failed mutations never leave false or orphan events.
2. Enforce append-only rows with bounded actor/scope/version/metadata,
   redaction, and an explicit retention-only delete path.
3. Add a safe bounded retention loop with configurable env bounds and recorded
   purge counts while preserving the existing events read API and permissions.
4. Keep the change focused on backend/migration/tests; no UI or response-shape
   change is needed.

## Non-goals

- Rewriting fg-39 DONE history or changing the existing event action names or
  `GET /repo-profile/events` response shape.
- New frontend event timeline UI or per-field diff rendering.
- Changing profile approval, validation or activation policy.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | All current `repo_profile_events` writes come from `RepoProfileService`; no other service or agent inserts into the table. | Another writer could bypass transactional coupling, metadata bounds or redaction. | Repository grep for `repo_profile_events` found only `RepoProfileService`, tests and migrations. | validated |
| A2 | Profile lifecycle events are audit-critical, so failing closed when the event cannot be written is acceptable and preferred over losing audit history. | A DB/audit outage would make profile edits fail with an error instead of silently succeeding. | Product request for audit-grade D18; fail-closed tests cover create/update/activate. | validated |
| A3 | No frontend component consumes profile events yet; only the generated `RepoProfilesService` client exists and the API response shape stays unchanged. | A UI change or contract regeneration would be needed. | Frontend grep found only generated service and no component using events. | validated |
| A4 | PostgreSQL supports session GUCs and PL/pgSQL triggers (already used by `harness_events` and `pool_lease_events`). | Trigger-based purge opt-in would not work on another database engine. | Existing migrations 051/092/098 and real-PG tests. | validated |
| A5 | A 365-day default retention window is safe for audit history and `0` is an explicit operator opt-out; profile rows themselves are never deleted by retention. | Default could be too short/long for an operator policy; they can configure env bounds. | Env bounds and retention unit/integration tests. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `create`, `update`, `activate`, `reactivate` and `retire` write their event rows with the same transaction client as the profile mutation; an event write failure rolls back the mutation and returns an error, and no event or profile change is committed. | Unit and real-PG tests cover all lifecycle actions, exact transaction ordering (`COMMIT` last), fail-closed rollback for create/update/activate, and no orphan event after failure. |
| FR2 | Database append-only protection rejects every `UPDATE` and non-retention `DELETE` on `repo_profile_events`, parent deletion cannot cascade/rewrite events, and an authorized retention transaction can opt in via a session GUC; event constraints bound action/status/version/scope and metadata type/size. | Migration unit + real-PG disposable-schema test proves trigger rejection, GUC purge, no cascading FKs, constraint failures, parent-delete survival and rollback. |
| FR3 | Bounded retention deletes only events older than the configured window in capped batches, supports `0` disabling deletion, rolls back on a mid-pass failure, logs purge counts, and runs at startup plus a configurable interval. | Unit tests cover batch/cap/cutoff/disabled/partial-failure/env bounds/start loop; real-PG test verifies old events removed, recent events kept, and second capped pass drains the remainder. |
| FR4 | Existing event reads preserve owner/super-admin access, pagination bounds, newest-first ordering and response fields; no frontend/UI change is required for this ticket. | Existing API and service listEvents tests plus real-PG lifecycle read test pass unchanged in shape. |
| FR5 | All current profile lifecycle event types are strict transactional audit events with no best-effort fallback; any future non-critical profile telemetry must use a separate explicit best-effort path rather than this audit writer. | Fail-closed tests reject mutations when event writes fail; design/register records the policy and deferred D2. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Event metadata is bounded (max 16 KiB, depth/keys/array/string limits) and redacted for secret-like keys and credential patterns before storage; invalid actions/scope/version/status fail validation; DB constraints mirror the bounds. | Unit tests prove redaction/truncation/size rejection/invalid fields; real-PG tests prove DB constraint rejection and redacted stored metadata. |
| NFR2 | Migration `101_repo_profile_event_audit.sql` applies idempotently after 098, has a rollback that removes only the audit hardening and restores safe parent FKs (including rollback with historical orphan rows), and leaves profile event read behavior intact. | Migration static tests and real-PG apply/rollback test verify registration, trigger/constraint behavior, rollback and restored FK cascade. |
| NFR3 | Retention configuration is startup-validated and documented (`REPO_PROFILE_EVENT_RETENTION_DAYS`, `_INTERVAL_SECONDS`, `_BATCH_SIZE`, `_MAX_BATCHES`) with safe defaults (365 days, 6h, 1000, 20), bounded values and Compose forwarding. | Env validation, `.env.example` parity and service config/start-loop tests pass. |

## In scope

- Backend migration 101 + rollback, `RepoProfileEventService`,
  `RepoProfileService` transactional event writes, startup retention loop,
  env validation/example and Compose forwarding.
- Unit, API-adjacent read regression and real-PostgreSQL integration tests.
- Planning suite and index rows only.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Unchanged route and response shape for `GET /projects/:projectId/repo-profile/events`; pagination/403 behavior preserved. | `backend/src/api/repoProfiles.js`, `backend/src/__tests__/repoProfilesApi.test.js` |
| Database/migrations | New `101_repo_profile_event_audit.sql` + rollback; drops 067 event FKs, adds constraints/index/append-only trigger; registered after 098 in `apply.js`. | `backend/src/migrations/101_repo_profile_event_audit.sql` |
| Frontend | None; generated `RepoProfilesService` client already exists and response shape is unchanged. | `frontend/src/api/generated/services/RepoProfilesService.ts` |
| Agent/harness | None; agents do not read or write repo profile events. | `agent/` unaffected |
| Permissions/auth | Unchanged; event writes use existing owner/super-admin mutation path and event reads remain owner/super-admin only. | `RepoProfileService.assertCanWrite`, `listEvents` |
| Background jobs/external calls | New startup + interval retention loop in `index.js`; logs purge counts; no external provider calls. | `backend/src/services/RepoProfileEventService.js`, `backend/src/index.js` |
| Downstream tickets | Closes fg-39 D18 without editing fg-39 DONE history; D1/D2 remain in this suite register. | `planning/DONE/fg-39-repo-environment-profiles/00_ARCHITECT_CHECKLIST.md` (reference only) |
| Rollback | Revert commit or apply `101_repo_profile_event_audit_rollback.sql`; restore best-effort event writes by reverting code. Retention can be disabled with days `0`. | `101_repo_profile_event_audit_rollback.sql` |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Retention metrics/health endpoint and future non-critical best-effort telemetry
  — see `00` D1 and D2.

## Dependencies

- Depends on: fg-39 D10 event table and service; fg-39 D18 deferred scope.
- Blocks: none.
