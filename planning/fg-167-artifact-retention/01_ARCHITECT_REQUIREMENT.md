# 01 — Requirement (fg-167)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

`harness_privacy_policies.artifact_retention_days` defaults to 7 and is
accepted by the privacy API, but no worker or deletion path reads it. Projects
accumulate uploaded ticket attachments, QA report evidence, repo-profile
validation outputs, evaluation reports and terminal harness-run checkpoints
forever. Enabling cleanup naively would also be unsafe: existing policy rows
already carry a default day count, so cleanup must be explicitly opted in and
must not delete existing artifacts unexpectedly on upgrade.

## Goals

1. Add explicit project-scoped opt-in artifact retention with bounded days,
   validation, audit, existing privacy GET/PUT auth/membership and UI support.
2. Add a bounded, configurable cleanup worker that processes only opted-in
   projects, isolates partial failures and removes associated attachment files
   safely.
3. Cover the discovered stored artifact classes that are not already handled by
   event retention or on-disk workspace deletion, preserving active,
   non-expired and other-project data plus all audit records.

## Non-goals

- Event retention (fg-41) or on-disk workspace deletion (fg-44/fg-58).
- Retaining/deleting live ticket planning documents or messages.
- Manual cleanup triggers, per-class windows, archival/compression or new
  artifact stores — see `00` Deferred register.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Existing `harness_privacy_policies.artifact_retention_days` + a new `artifact_retention_enabled` column is sufficient; default false prevents upgrade deletion. | A separate table or data migration would be needed. | Migration 099 integration test shows existing rows get false; unit policy tests show default false. | validated |
| A2 | `ticket_attachments` is the only backend-managed binary artifact store; files live under `uploads/tickets/<ticketId>/`. | Additional file stores would need safe deletion handlers. | `TicketAttachmentService` and `middleware/multer.js` audit; `02` current state. | validated |
| A3 | QA evidence and repo-profile validation outputs can be scrubbed in place without breaking required-QA gates or profile activation history; eval runs and terminal checkpoints can be deleted only when finished/terminal. | Rows would need deletion or schema changes. | Service SQL keeps row status/verdict and excludes active queued/claimed/running rows; integration tests cover preservation. | validated |
| A4 | The backend has no shared object store for eval `logs_path`; it is only a redacted string reference. | External files would leak. | `EvalService` audit; deferred in `00` D4. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Extend the project privacy policy with explicit `artifactRetentionEnabled` (boolean) and bounded `artifactRetentionDays` (1–3650), persist both, include them in the policy audit payload, and expose them via existing project-admin privacy GET/PUT auth/membership. Invalid types/bounds return 400. | Default policy returns disabled; upsert persists/validates both; route passes them through and denies member/non-member; migration adds opt-in column default false. |
| FR2 | Add a bounded cleanup service/worker that starts at startup and on a configurable interval, processes only projects with explicit opt-in, clamps interval/batch/max-batches/max-projects, runs per-class batches with cap/stop semantics, isolates partial failures, and fails closed on the policy query. | Config bounds tests; cleanup eligibility/batch/cap tests; top-level failure test; class error isolation; worker start/stop and zero-disable tests. |
| FR3 | Clean the covered artifact classes project-scoped: expired `ticket_attachments` rows + contained files, terminal QA evidence summaries, terminal repo-profile validation outputs, finished eval runs/tasks, and terminal harness-run checkpoints. Preserve non-expired, active, other-project and opt-out data; reject traversal/symlinks; never delete audit events or duplicate workspace deletion. | Real-PG integration test deletes/scrubs only expected rows, preserves all negative cases and the outside traversal file; unit path/containment/partial-failure tests; cap test leaves remainder for next pass. |
| FR4 | Expose artifact retention opt-in and days in the existing Harness Observability privacy panel, loading existing values, saving both fields through the privacy API, enforcing bounded number input and displaying save/validation errors. | Vitest component test covers load, disabled state, payload, saved status and error display. |
| FR5 | Record cleanup results as an append-only `audit.privacy` event with bounded counts/failures/capped flag only (no paths, filenames or content) and no weakening of existing privacy deletion/export/event-append-only behavior. | Unit/integration audit assertions inspect counts and absence of filenames/paths; existing privacy service/route/event tests remain green. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Project scoping, auth and injection safety: all cleanup SQL is parameterised and filtered by project id; top-level policy errors fail closed; route requires project-admin/super-admin with project membership; no cross-project deletion. | Integration test with opted-in, opt-out and no-policy projects; SQL/parameter assertions in unit tests; existing API auth tests. |
| NFR2 | Default-safe additive rollout and rollback: no existing artifact is deleted until a project explicitly enables retention; migration 099 is additive with an idempotent rollback and is registered after 098; env defaults are safe/clamped. | Migration transaction test forward/rollback/reapply and column default false; service tests show default/no-policy projects untouched. |
| NFR3 | Real-PostgreSQL coverage for migration apply/rollback and cleanup eligibility/containment/caps/audit, using the existing `DATABASE_URL` integration pattern and a disposable database rather than shared production data. | `artifactRetentionMigration.test.js` and `artifactRetention.integration.test.js` pass against a disposable pgvector PostgreSQL container during verification. |
| NFR4 | Compatibility: existing privacy deletion/export/append-only audit behavior, generated OpenAPI/frontend client artifacts, env validation, lint, typecheck and build remain valid. | Targeted existing privacy tests, `check-generated-api.sh`, planning checks and full `scripts/verify-local.sh` pass. |

## In scope

- Backend migration, policy validation/audit, cleanup service/worker, env
  validation/docs, existing privacy API contract docs.
- Frontend privacy panel controls and tests.
- Planning suite + index rows; fg-42 D8 is left untouched in `DONE` for
  post-merge reconciliation.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Existing `GET/PUT /api/v1/harness/projects/:projectId/privacy-policy` now exposes `artifactRetentionEnabled` and documents `artifactRetentionDays`; auth/membership unchanged. | `backend/src/api/harnessObservability.js`; OpenAPI regenerated |
| Database/migrations | Additive migration 099 adds `artifact_retention_enabled BOOLEAN NOT NULL DEFAULT FALSE` + partial index; rollback drops both. | `backend/src/migrations/099_artifact_retention.sql` + rollback |
| Frontend | Privacy panel adds opt-in checkbox/day input; API type adds the boolean field. | `frontend/src/views/HarnessObservability.vue`, `frontend/src/api/harnessObservability.ts` |
| Agent/harness | None; agent policy handoff unchanged. | `agent/` unchanged |
| Permissions/auth | Unchanged project-admin/super_admin + `PROJECT_UPDATE` + project membership on privacy GET/PUT. | `backend/src/api/harnessObservability.js` |
| Background jobs/external calls | New bounded in-process retention worker started in non-test API runtime with startup tick + interval, unref'd timer and shutdown stop; no external calls. | `backend/src/index.js`, `backend/src/services/ArtifactRetentionService.js` |
| Env/config | `ARTIFACT_RETENTION_INTERVAL_SECONDS`, `_BATCH_SIZE`, `_MAX_BATCHES`, `_MAX_PROJECTS` validated and documented in Compose/.env.example/README. | `envValidation.js`, `docker-compose.yml`, `.env.example`, `README.md` |
| Downstream tickets | Implements fg-42 D8 without rewriting its DONE history; fg-167 follow-ups recorded in `00`. | `planning/DONE/fg-42-harness-privacy/00_ARCHITECT_CHECKLIST.md` unchanged |
| Rollback | Deploy migration + code safely; rollback = revert code + run migration 099 rollback (drops opt-in flag/index; existing rows and artifact data remain). | migration rollback test |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Historical planning document version retention — see `00` D1.
- Per-class retention windows — see `00` D2.
- Manual cleanup trigger/dashboard and new metrics — see `00` D3/D5.
- External eval log-file lifecycle — see `00` D4.

## Dependencies

- Depends on: fg-42 (privacy policy/audit/API), fg-41 (events/audit store),
  fg-44/fg-58 (workspace deletion boundary).
- Blocks: none; D8 reconciliation in fg-42 after merge.
