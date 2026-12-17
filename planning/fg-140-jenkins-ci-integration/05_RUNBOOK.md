# 05 — Runbook (fg-140)

Operational procedure for the Jenkins CI broker. Status, requirements and
deferrals live in `00`/`01`; this file contains procedures only.

## Prerequisites

- Additive migration `088_ci_jenkins.sql` applied and ready to roll back.
- `CI_INTEGRATION_ENABLED=true` only for the rollout project; default is `false`.
- A dedicated Jenkins service account with build permission on the allowlisted
  job(s) and read/build-log permission for those jobs only. No admin, script
  console, credentials, node, plugin or unrestricted job access.
- Backend reachability to Jenkins (no sandbox egress to Jenkins required).
- For optional webhooks, a project webhook secret configured in Jenkins and
  the same secret stored once in the project CI config.

## Health signals

| Signal | Normal | Investigate |
|---|---|---|
| `ci_builds.status` | `queued` → `running` → `success` | Stuck `queued`/`running` beyond deadline; repeated `error` |
| `ci_build_events` | trigger/transition/webhook/log-read rows present | Missing actor, repeated rejections, secret in metadata |
| `CiBuildReconciler` sweep | bounded batch, no growing stuck rows | Poll timeouts, queue timeout or stale `last_polled_at` |
| Merge/autonomy gate | configured Jenkins check `success` at reviewed SHA | Pending/missing/failed check blocking merge without a build row |
| Webhook | valid signatures accepted; duplicates no-op | Signature failures, replay rises or terminal state regression |
| Logs route | bounded redacted chunk with `nextOffset`/`truncated` | Oversized response, redaction miss or raw log in DB |

## Inspect

```sql
SELECT id, project_id, ticket_id, job_path, head_sha, status,
       queue_id, build_number, error_code, updated_at
FROM ci_builds
ORDER BY created_at DESC
LIMIT 20;

SELECT event_type, actor_type, actor_id, metadata, created_at
FROM ci_build_events
WHERE ticket_id = :ticket_id
ORDER BY created_at DESC
LIMIT 50;

SELECT project_id, provider, base_url, default_job, check_name, enabled, updated_at
FROM project_ci_configs;
```

```bash
curl -sS "$BACKEND/api/v1/projects/$PROJECT_ID/ci-config" \
  -H "Authorization: Bearer $JWT"
curl -sS "$BACKEND/api/v1/tickets/$TICKET_ID/ci/builds" \
  -H "Authorization: Bearer $JWT"
```

Never print API tokens, webhook secrets or raw Jenkins environment variables.

## Recover

1. Confirm the project config is enabled and `CI_INTEGRATION_ENABLED=true`, and
   that the job path is still in `allowed_jobs`.
2. Run the project `POST /ci-config/test`; fix Jenkins auth/CSRF/job errors or
   rotate the project token.
3. For a stuck queued build, verify the Jenkins queue item; when the bounded
   timeout marks it `error`/`aborted`, request a new trigger for the same SHA
   (the old terminal build is not reused).
4. For missed webhooks, let the manager reconcile sweep run or trigger a
   status read; polling is the authoritative fallback. Confirm no terminal
   build regressed.
5. If logs fail, check Jenkins console response and bounds; never fetch raw
   logs into application logs or prompts to debug.

## Dead-letter / escalate

1. Stop automatic triggers by disabling the project config or setting
   `CI_INTEGRATION_ENABLED=false`; required Jenkins check then stops applying.
2. Do not delete `/app` data or broad-prune CI records; preserve `ci_builds`
   and `ci_build_events` for incident review.
3. Escalate repeated: 401/403 from Jenkins, SSRF/host rejection, signature
   failures, or secret/redaction alarms. Rotate the Jenkins API token and
   webhook secret before re-enabling.

## Rollback

1. Set `CI_INTEGRATION_ENABLED=false` in the backend/manager deployment and
   restart; existing provider checks and merge/canary paths continue.
2. Alternatively disable/delete the project CI config for the rollback scope.
3. If schema removal is required after all CI data is no longer needed, run
   `088_ci_jenkins_rollback.sql` through the migration rollback path; this drops
   only CI tables/indexes and does not touch project repo or check tables.
4. Rotate/revoke the Jenkins service-account token if it may have leaked.

## Crash scenarios

| Crash point | Expected state | Recovery |
|---|---|---|
| After `ci_builds` insert before Jenkins trigger | `queued` row with no queue/build id | Reconciler/queued timeout marks error or retry creates idempotent trigger |
| After Jenkins trigger before queue id stored | Build may exist in Jenkins without local link | Reconcile by project/job/SHA or mark error after bound; manual retry dedupes active build |
| After webhook received before DB commit | Event not acknowledged/applied | Jenkins retry or polling reconciles; signature/replay check remains idempotent |
| During log fetch | No raw log stored | Retry chunk from caller offset; redaction/bounds apply on every request |
| Manager restart with `running` builds | Rows remain `running` | Startup sweep resumes bounded polling; deadline maps stuck rows to error |

## Review evidence

| Check | Command / signal | Expected |
|---|---|---|
| Migration | `npm run test:integration -- ciJenkins` / migration tests | 088 apply, rollback, re-apply pass; no unrelated tables dropped |
| Auth scope | `npm test -- ciRoutes.test.js` | cross-project/ticket, role/grant and webhook rejection pass |
| Gate | `npm test -- mergeService.test.js autonomyGate.test.js` | pending/failure/missing block; success passes at exact SHA |
| Secret/log safety | `npm test -- ciRoutes.test.js ciConfigService.test.js` + agent `CiClientTest` | sentinel secrets absent; chunk bounds enforced |
| Secret rotation | config/test route + audit rows | old token invalidated/masked; no plaintext in audit |

## Do not

- Give Jenkins API tokens or admin credentials to the OpenCode child, sandbox,
  provider config, prompts or repository files.
- Allow arbitrary job names, URLs, Jenkins parameters or redirects from request
  input; only the project allowlist and fixed ticket/SHA parameters.
- Treat pending, aborted, unstable or failed Jenkins builds as green.
- Store raw Jenkins logs or expose them without redaction and size limits.
- Use broad Jenkins cleanup or migration rollback while CI data is still needed.
