# 02 — Design (fg-169)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | Yes | `backend/src/api/repoProfiles.js`, `backend/src/services/RepoProfileService.js` | Events were appended after `COMMIT` by a best-effort helper that caught and warned on failure; update used separate pool queries. |
| Database table/column | Yes | `backend/src/migrations/067_repo_profile_events.sql` | No append-only trigger, no metadata/version/status bounds, cascading/SET NULL FKs rewrite/delete rows, no retention index/policy. |
| Event retention/worker | No | `backend/src/index.js` (existing retention patterns for harness/webhook/agent token events) | No profile event retention loop or env configuration. |
| Frontend API client | Yes | `frontend/src/api/generated/services/RepoProfilesService.ts` | Generated event read client exists; no hand-written API function or UI component consumes events. |
| Frontend view/component/route | No | grep across `frontend/src` found no profile-event consumer | No UI change required; existing API shape is preserved. |
| Agent code | No | `agent/` checked | Agents do not read/write profile events. |

**Key insight:** Backend/database-first hardening of the existing fg-39 D10
event table; no frontend or agent contract change.

## Design summary

A new `RepoProfileEventService` owns event normalization, bounded/redacted
metadata, transactional insert, retention purge and the retention loop. Every
`RepoProfileService` lifecycle mutation passes its existing transaction client
to `RepoProfileEventService.record(client, event)`. The insert happens before
`COMMIT`; any failure throws, the mutation transaction rolls back and the API
returns an error. Current lifecycle actions are all audit-critical, so there is
no best-effort fallback for them; a future non-critical telemetry event must not
reuse this writer (D2). Existing reads remain in `RepoProfileService.listEvents`
with the same SQL shape, ordering, pagination and authorization.

Migration 101 upgrades the 067 table in place. It drops the event foreign keys
(matching `harness_events`/`pool_lease_events`) so deleting a project/profile/
user can neither cascade-delete nor rewrite immutable history, adds check
constraints for positive project/actor, bounded version/status and object
metadata <= 16 KiB, adds `(created_at, id)` for retention, and installs a
`BEFORE UPDATE OR DELETE` trigger. Updates always raise; deletes raise unless
the transaction-local setting `repo_profile.allow_event_purge = 'on'` is set.

Retention deletes only rows with `created_at < cutoff`, in bounded batches inside
one transaction that sets the purge GUC. A mid-pass error rolls the transaction
back and logs the failure; success logs deleted rows, batch count, retention
days and cap state. `REPO_PROFILE_EVENT_RETENTION_DAYS` defaults to 365 and `0`
disables deletion; interval (60s–7d), batch (1–1000) and max batches (1–20) are
clamped/validated and documented. `index.js` starts the loop only outside test
mode and registers its stop function with graceful shutdown.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Keep best-effort writes and only add DB trigger | Minimal service change | Still allows committed profile changes without audit evidence and orphan events on rollback. | Rejected; audit-grade requires transactional coupling and fail-closed behavior. |
| Move events into `harness_events` audit store | Single append-only store | Breaks existing event table/query/API, mixes project profile scope with run events, and needs larger migration/read rewrite. | Rejected; upgrade the existing table in place. |
| Add new columns/defer FK changes | No FK drop | Cascades/SET NULL still conflict with append-only history. | Rejected; drop event FKs like other append-only tables. |
| Delete unbounded in one query | Simple | Can lock/delete a huge audit table at once. | Rejected; bounded batches with a cap and logged counts. |

## Data model & migrations

```sql
ALTER TABLE repo_profile_events
  DROP CONSTRAINT IF EXISTS repo_profile_events_project_id_fkey,
  DROP CONSTRAINT IF EXISTS repo_profile_events_profile_id_fkey,
  DROP CONSTRAINT IF EXISTS repo_profile_events_actor_id_fkey;
-- positive project/actor, version 1..1000000, draft/active/inactive status,
-- object metadata <= 16 KiB, (created_at, id) index, append-only trigger with
-- repo_profile.allow_event_purge='on' delete guard.
```

- Migration: `backend/src/migrations/101_repo_profile_event_audit.sql`
- Rollback: `backend/src/migrations/101_repo_profile_event_audit_rollback.sql`
- Backfill: none; existing rows remain readable and satisfy the new bounds.
- Apply order: appended after 098 in `SQL_FILES` in `backend/src/migrations/apply.js`.
- Rollback restores the three 067 foreign keys as `NOT VALID` so rollback still
  succeeds if parents were deleted while the append-only table held history;
  new rows are still checked and future cascades apply.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/projects/:projectId/repo-profile/events` | JWT owner/super_admin | Existing `limit` (1–200) / `offset` (≥0); unchanged | Unchanged `{ success: true, data: rows }` fields including `metadata` | 400 invalid pagination, 403 non-owner |

No route or response-shape changes; no OpenAPI/client regeneration needed.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Event insert fails during mutation | Constraint/error/DB outage at event write | Mutation rejects; transaction rolls back | Unit fail-closed tests and real-PG constraint rejection verify no profile/event change; retry once audit DB is healthy | Retry request; investigate DB/constraint error |
| Direct SQL update/delete | Manual SQL or buggy code tries to mutate history | Trigger raises `append-only` / `retention` error | Real-PG trigger tests; only retention GUC can delete | Do not bypass trigger; use retention env/service |
| Parent deletion attempts cascade | Delete project/profile/user after migration | Event FKs removed; parent delete succeeds without rewriting rows | Real-PG parent-delete survival + rollback FK test | None; immutable history retained |
| Metadata oversized or malformed | Caller passes huge/non-object metadata | Service validation or DB check rejects | Unit normalize/metadata tests and real-PG constraint checks | Fix caller metadata; mutation fails closed |
| Retention batch fails mid-pass | DB error after one or more batches | Error propagates; transaction rolls back and logs failure | Unit partial-failure rollback test; real-PG bounded purge test | Investigate DB; next loop pass retries |
| Retention configured invalid | Bad env value | Startup `validateEnv` rejects out-of-range in production; service falls back/clamps in isolated calls | Env validation and config unit tests | Correct env value; `0` explicitly disables deletion |
| Rollback with historical orphan events | Parents deleted while events were retained | Rollback uses `NOT VALID` FKs | Real-PG apply/rollback test with valid rows; rollback constraint restore checked | Validate FKs later if desired; no failure on rollback |

## Security considerations

- Authentication: unchanged JWT owner/super_admin for reads; profile writes
  already require owner/super_admin (`assertCanWrite`).
- Authorization: event writes happen only inside authorized mutation paths; reads
  remain owner/super-admin only and paginated.
- Input validation: `RepoProfileEventService` validates action whitelist,
  project/actor positive integers, profile id length, version bounds, status
  whitelist, metadata object type and 16 KiB size; DB constraints mirror bounds.
- Secrets: metadata passes existing repo-profile redaction (`redactResult`) so
  secret-like keys/values become `[REDACTED]`; bounded strings/arrays/depth cap
  payload growth. Profile payloads are not copied into event metadata.
- Audit: every lifecycle mutation commits its event in the same transaction;
  append-only trigger prevents silent rewrites/erasure; purge passes log counts
  and the only allowed delete path is a transaction-local GUC used by the
  retention service.
- Rate limiting / abuse: admin-only low-frequency mutations; retention is
  batched and capped (`maxBatches`), run at startup then 6h default.
- Data exposure: event reads expose only existing fields and metadata; no
  secrets or PII are introduced into logs (retention logs counts/cutoff only).

## Performance

- Expected load: admin profile mutations and rare retention passes.
- Query/index risks: index `(created_at, id)` supports cutoff/order batch
  deletion; `(project_id, created_at DESC, id DESC)` remains for reads.
- Pagination: existing event read pagination unchanged (limit ≤200).

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Audit outage blocks profile changes | Admin cannot save/activate profile during DB audit failure | Intended fail-closed audit behavior; surfaced as error, tests assert rollback |
| Old event rows from pre-101 may have metadata under bound | none | Existing D10 metadata is tiny; migration constraints apply to existing rows and tests verify migration |
| Rollback restores FK over orphan history | FK creation could fail if validated | Rollback uses `NOT VALID`; new rows still checked |
| Retention deletes old active-profile creation event | Audit history before window lost by policy | Explicit bounded policy, 365-day default, `0` disables; only past cutoff deleted and counts logged |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Transactional coupling | Event must share the mutation transaction and fail closed | `backend/src/__tests__/repoProfileService.test.js` transactional tests + `integration/repoProfileEventAudit.test.js` |
| Append-only migration | Trigger/GUC/FK drop and rollback must work on real PostgreSQL | `integration/repoProfileEventAuditMigration.test.js` apply/rollback/parent-delete test |
| Metadata bounds/redaction | Secret values/oversized payloads must not persist | `repoProfileEventService.test.js` + real-PG constraint/redaction test |
| Retention batching/failure | Must not delete recent rows or partially commit | `repoProfileEventService.test.js` capped/partial tests + real-PG retention test |
| Existing read API | Shape, ordering, permissions must stay unchanged | `repoProfilesApi.test.js`, `repoProfileService.test.js` listEvents, `integration/repoProfiles.test.js` |

## Rollout

1. Apply migration 101, deploy backend with transactional event writes and
   retention defaults (365 days), verify health/startup log and existing event
   reads. Set `REPO_PROFILE_EVENT_RETENTION_DAYS=0` temporarily if an operator
   wants to pause deletion during rollout.
2. Rollback: revert backend commit and apply
   `101_repo_profile_event_audit_rollback.sql`; event table returns to best-effort
   operational logging with original FKs.
