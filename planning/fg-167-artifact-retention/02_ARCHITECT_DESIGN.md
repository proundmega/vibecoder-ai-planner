# 02 — Design (fg-167)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Privacy policy + retention setting | Yes | `backend/src/migrations/053_harness_privacy.sql`, `backend/src/services/HarnessPrivacyService.js` | `artifact_retention_days` exists (1–3650, default 7) but unused and no opt-in flag; UI omitted it. |
| Privacy API/panel | Yes | `backend/src/api/harnessObservability.js` (`GET/PUT /harness/projects/:projectId/privacy-policy`), `frontend/src/views/HarnessObservability.vue` | Admin/membership gated; exposes event retention only; artifact days not rendered. |
| Ticket attachments/file store | Yes | `backend/src/migrations/016_ticket_planning.sql` (`ticket_attachments`), `backend/src/services/TicketAttachmentService.js`, `backend/src/middleware/multer.js`, `uploads/tickets/<ticketId>/` | No expiry/cleanup; delete helper uses simple `path.join` + basename. |
| Planning files | Yes | `backend/src/migrations/016_ticket_planning.sql` (`ticket_planning`), `backend/src/services/TicketPlanningService.js` | Live versioned docs; not an ephemeral artifact store (see `00` D1). |
| QA evidence/reports | Yes | `backend/src/migrations/097_qa_verifications.sql`, `backend/src/services/QaVerificationService.js` | `summary`/`evidence` retained forever; row status/verdict used by required-QA gate. |
| Repo profile validation outputs | Yes | `backend/src/migrations/050_repo_profiles.sql`, `backend/src/services/RepoProfileValidationService.js` | `result`/`error` retained forever; success rows used for activation history. |
| Harness run artifacts/eval reports | Yes | `backend/src/migrations/045_harness_runs.sql` (`harness_checkpoints`), `backend/src/migrations/051_harness_events.sql` (events), `backend/src/migrations/087_eval_harness.sql` (`eval_runs`, `eval_tasks`) | Events have fg-41 retention; checkpoints and eval runs unbounded; eval `logs_path` is only a string reference (no backend file store). |
| Workspace deletion | Yes | fg-44/fg-58 supervisor storage lifecycle | Already owns on-disk workspace cleanup; must not be duplicated. |
| Existing privacy deletion/export/audit | Yes | `HarnessPrivacyService.deleteProjectData/exportProjectData`, `harness_events` append-only trigger (051) | Remain unchanged; cleanup appends `audit.privacy` only. |

**Key insight:** `artifact_retention_days` already exists, but safety requires a
separate default-false opt-in column and a project-scoped cleanup worker
because the existing policy default (7 days) would otherwise start deleting
data after upgrade. Most artifact payloads are database rows/JSON; only
`ticket_attachments` owns files on disk.

## Design summary

Migration 099 adds `artifact_retention_enabled BOOLEAN NOT NULL DEFAULT FALSE`
plus a partial index to `harness_privacy_policies`. `HarnessPrivacyService`
validates the boolean strictly, validates days 1–3650, persists both and
includes them in the existing `audit.privacy` `policy_updated` payload. The
existing privacy GET/PUT route and frontend panel are extended; no new auth
path is introduced.

`ArtifactRetentionService` selects at most `ARTIFACT_RETENTION_MAX_PROJECTS`
policy rows where `artifact_retention_enabled = TRUE`, using a persistent
keyset cursor (`project_id > cursor`) so passes rotate through every opted-in
project instead of repeatedly scanning the lowest project ids. The query fetches
`maxProjects + 1` rows to detect truncation; the pass advances the cursor to the
last processed project when more remain, resets it once the tail is reached, and
reports `projectsTruncated`, `maxProjects` and `nextProjectCursor` in the
summary/log plus an `artifact_retention_projects_truncated` `audit.privacy`
event (counts/cursor only). For each project it computes
`cutoff = now - artifact_retention_days`, then runs five bounded project-scoped
cleanups in batches up to `ARTIFACT_RETENTION_MAX_BATCHES`:

| Class | Action | Eligibility guard |
|---|---|---|
| `ticketAttachments` | Unlink safely contained file, then delete `ticket_attachments` row | `ticket.project_id`, `created_at < cutoff`; reject traversal/symlink/missing-safe cases |
| `qaEvidence` | Scrub `summary = NULL`, `evidence = '{}'` (row/status/verdict kept) | terminal statuses only; `COALESCE(completed_at, updated_at, created_at) < cutoff` |
| `repoProfileValidationResults` | Scrub `result = '{}'`, `error = NULL` | `succeeded`/`failed` only; `COALESCE(finished_at, created_at) < cutoff` |
| `evalReports` | Delete finished `eval_runs` (tasks cascade) | `finished_at IS NOT NULL AND finished_at < cutoff` |
| `harnessCheckpoints` | Delete checkpoints | terminal run status only, joined through ticket project; never `running` |

For project attachment files, `resolveAttachmentFilePath` requires a positive
numeric ticket id, rejects `..`/NUL/non-filename paths, resolves inside
`<uploadDir>/<ticketId>/` and checks prefix containment; cleanup also rejects
symlinks and treats `ENOENT` as an absent file. Attachment batches page by the
`(created_at, id)` keyset cursor, advancing past failed rows so invalid, symlink
or unlink-failing poison rows cannot head-of-line block later eligible rows; the
per-project attachment cursor resumes across capped passes and resets at the end
of the scan so failed rows are retried on the next rotation. Partial failure
isolation is per project, class and attachment row. When anything was deleted,
failed or capped, the service appends one `audit.privacy` event
`{action:'artifact_retention_cleanup', retentionDays, cutoff, deleted, failures, capped}`
with counts only; pass-level project truncation appends the counts/cursor-only
event above.

The worker starts in `backend/src/index.js` (startup tick + unref'd interval),
with interval 0 disabling it; timers are stopped in graceful shutdown. Env
values are validated at startup and clamped in the service.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Use existing `artifact_retention_days > 0` directly without a flag | No migration | Existing/default 7-day rows would start deleting data on upgrade; no way to disable while keeping days | Rejected; explicit `artifact_retention_enabled=false` default. |
| Delete QA/validation rows instead of scrubbing payloads | Less data left | Breaks required-QA gate lookups and profile activation evidence history | Rejected; scrub report payloads and preserve row lifecycle fields. |
| Delete `ticket_planning` history as an artifact | Reduces rows | Planning documents are live ticket content owned by planning/collaboration | Rejected; deferred in `00` D1. |
| Per-class days columns in this ticket | Flexible | Larger API/UI/migration surface; single project window already bounds the high-risk gap | Rejected for now; deferred in `00` D2. |

## Data model & migrations

```sql
ALTER TABLE harness_privacy_policies
  ADD COLUMN IF NOT EXISTS artifact_retention_enabled BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_harness_privacy_policies_artifact_retention
  ON harness_privacy_policies(project_id)
  WHERE artifact_retention_enabled;
```

- Migration: `backend/src/migrations/099_artifact_retention.sql`
- Rollback: `backend/src/migrations/099_artifact_retention_rollback.sql`
- Backfill: no; existing rows get the additive default `false` so no cleanup
  starts unexpectedly.
- Apply order: registered in `backend/src/migrations/apply.js` after
  `098_work_orchestration.sql`.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/harness/projects/:projectId/privacy-policy` | JWT project admin / super_admin, `PROJECT_UPDATE`, project membership | — | `{ success:true, data: { ..., artifactRetentionDays, artifactRetentionEnabled } }` | 400 invalid id, 403 role/membership, 404 project |
| PUT | `/api/v1/harness/projects/:projectId/privacy-policy` | same | Existing policy fields plus optional `artifactRetentionEnabled: boolean`, `artifactRetentionDays: 1..3650` | Updated policy with both fields | 400 validation, 403 role/membership, 404 project |

Cleanup is internal (worker); no manual trigger route is added.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Policy query fails/unavailable | DB error | Worker logs error; no deletes | Fail closed: `runOnce` rejects before any cleanup (`NFR1` unit test) | Fix DB connectivity; retry next interval |
| Attachment path traversal/symlink/unsafe path | Tampered `stored_path` or symlink | Path helper error / `lstat` symlink check | Reject/skip row, count failure, never unlink; outside file preserved (unit + real-PG test) | Inspect attachment row; no automatic retry loop |
| File unlink fails (permissions) | Filesystem error | Failure count + log | Row kept for retry; attachment keyset cursor advances past it so later valid rows still clean (`FR3` unit/real-PG tests); next rotation retries | Fix mount permissions; next pass retries |
| DB class error | Table/statement failure | `failures[class] > 0`, audit event | Isolate class/project; other classes still run (`NFR1` unit test) | Investigate failed class; artifacts preserved/partial |
| Batch cap reached | Backlog > batch × maxBatches | `capped:true` in result/audit; log metadata | Stop at cap; next interval resumes with attachment cursor (`FR2` cap tests) | Increase bounded env values or wait |
| Project cap exceeded | More opted-in projects than maxProjects | `projectsTruncated:true`, `nextProjectCursor`, truncation audit/log | Cursor rotates through remaining projects on later passes so none starve (`FR2` rotation test) | Increase bounded env value if faster rotation is needed |
| Audit write fails after cleanup | Event store unavailable | `auditFailed` + `projectsFailed`/error log | Deletions already bounded/complete; service logs; no rollback of files | Check event store; counts remain available in logs |
| Migration applied then rolled back | Operator rollback | Rollback test | Drops flag/index only; artifacts/policy days remain; cleanup stops because service requires column/flag | Re-apply migration or leave disabled |
| Existing default policy unexpectedly deletes | Upgrade with old rows | Migration test | New flag defaults false; existing rows read false; only explicit enable selects project | Verify policy before enabling |

## Security considerations

- Authentication/authorization: unchanged `verifyToken` + project-admin /
  super_admin role check + `PROJECT_UPDATE` permission + membership/super_admin
  check in `assertProjectAccess`.
- Tenant/project isolation: every query binds `project_id = $n`; project list
  comes only from explicit policy rows; ticket attachments delete re-checks
  ticket project in the DELETE; checkpoints join tickets by project.
- Input validation: `artifactRetentionEnabled` must be a boolean; days must be
  integer 1–3650 in service and Joi-free route (existing service validation
  returns 400); env validation bounds all worker knobs.
- File containment: `resolveAttachmentFilePath` numeric ticket dir, rejects
  `..`/NUL, basename reduction, prefix check within upload root and ticket
  directory; cleanup refuses symlinks; never deletes workspace directories.
- Audit and data exposure: cleanup audit payload contains only counts,
  retentionDays, cutoff, capped; truncation audit contains only maxProjects,
  projectsProcessed and cursor; no filenames/paths/payload content. Existing
  append-only `harness_events` trigger is untouched and audit rows are never
  deleted by cleanup.
- Fail closed: top-level policy query errors throw; no fallback scan of all
  projects; no dynamic SQL identifiers or string interpolation.

## Performance

- Expected load: one policy query per pass + at most maxProjects × classes ×
  maxBatches bounded statements. Defaults: 100 projects, 500 rows/batch, 20
  batches/project/class, 6h cadence.
- Query/index risks: partial policy index finds opted-in projects; cleanup
  queries filter by project/status/time and are bounded by LIMIT; existing
  indexes on ticket_attachments(ticket_id), eval_runs(project_id, finished_at),
  qa_verifications(project_id/status), checkpoints(run_id/created_at) support
  scans; no unbounded transaction.
- Pagination: class batches use LIMIT with `capped` leaving remainder for the
  next pass; project selection rotates via a bounded keyset cursor; attachment
  batches use `(created_at, id)` keyset pagination so poison rows do not block
  progress.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| QA gate loses evidence before merge | Gate only checks status/verdict; evidence scrubbed could reduce audit detail | Only terminal rows older than configured window are scrubbed; row/status/verdict retained; project opts in. |
| Latest QA/repo validation active | Deleting active rows breaks work | Status filters exclude queued/claimed/running; eval requires `finished_at`; checkpoints exclude running runs. |
| Attachment path tampering | Delete file outside uploads | Strict helper + symlink rejection + outside-file integration assertion. |
| Partial file deletion leaves dangling row or orphan | Retry or leak | Missing file deletes row; unlink failure keeps row for retry; DB failure counts failure; bounded logs. |
| Cleanup audit missing when all counts zero | Noise avoided | Audit emitted only when something deleted/failed/capped; policy changes audited separately. |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Opt-in default & migration | Unexpected deletion on upgrade | `099` default false + migration test; service query requires enabled TRUE |
| File containment/traversal | Arbitrary file unlink | `resolveAttachmentFilePath` tests + partial failure test + real-PG outside file assertion |
| Active/other-project preservation | Cross-tenant or live-work deletion | Real-PG integration negative cases for disabled/no-policy/recent/active rows and count assertions |
| Audit/append-only boundary | Privacy/audit weakening | Cleanup only INSERTs `audit.privacy`; existing audit row preserved; counts-only payload assertion |
| Bounded worker config | Runaway or unbounded passes | envValidation bounds + resolve* clamp tests + cap test + project-rotation/truncation test + worker stop test |
| Head-of-line / starvation | Poison attachment rows or >maxProjects projects block others forever | Attachment keyset cursor test (unit + real PG), project rotation test showing all projects processed and cap audited |

## Rollout

1. Apply migration 099 (additive, default disabled); deploy backend service/worker
   and frontend panel. No deletion occurs until a project admin enables artifact
   retention.
2. Rollback: revert code and run `099_artifact_retention_rollback.sql`; existing
   artifacts and policy day values remain; re-applying is idempotent.
3. After merge, reconcile fg-42 D8 in the done suite (out of scope for this PR).
