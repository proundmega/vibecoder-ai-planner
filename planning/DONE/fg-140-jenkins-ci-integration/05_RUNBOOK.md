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
- For local/LAN Jenkins without an inbound GitHub webhook, use the outbound
  polling runner documented in `scripts/jenkins/README.md`; backend CI
  reconciliation remains authoritative for build status.
- New projects should be onboarded with `scripts/jenkins/onboard-project.sh`
  and the tracked `Jenkinsfile.example`/checklist in `scripts/jenkins/README.md`;
  the fixed trigger contract remains `TICKET_ID`, `GIT_SHA`, `GIT_REF`,
  `BASE_BRANCH` and `PR_URL`.
- For optional webhooks, generate/rotate the project webhook secret through
  `POST /api/v1/projects/:projectId/ci-config/webhook-secret`, copy the
  one-time plaintext value into Jenkins, and never expect to read it again.
  Rotation/clear invalidates the old secret immediately; polling covers
  missed webhook events.
- Reviewer runtimes on `opencode`/`opencode-go` project providers must set
  `REVIEW_HARNESS_MODE=opencode` (allowed: `legacy` or `opencode`). The agent
  Compose service forwards `REVIEW_HARNESS_MODE` (default `legacy`) and
  `REVIEW_LEGACY_SHADOW` (default `false`, allowed `true`/`false`); OpenCode
  providers never run the incompatible legacy direct reviewer.

## Credential hardening (fg-148)

Defaults are GitHub App mode (`GITHUB_AUTH_MODE=app`, `ALLOW_PAT=false`) in
`.env.example`, `backend/.env.example`, `agent/.env.example` and
`docker-compose.override.yml`. PAT/shared-token mode is an explicit
local-development-only opt-in: set both `GITHUB_AUTH_MODE=pat` and
`ALLOW_PAT=true` on backend and agent for disposable local use only. Never use
shared human/admin Jenkins tokens in production.

### Dedicated per-project Jenkins service account

Create one service account per project (or project-scoped folder) with only the
permissions required for its allowlisted job(s). Prefer a separate, temporary
onboarding account or folder-scoped grant for job creation/configuration.

| Jenkins permission | Runtime CI broker | Onboarding (target folder/job only) |
|---|---|---|
| `Overall/Read` (CSRF crumb) | yes | yes |
| `Job/Read` | yes, allowlisted job(s) | yes, target job/folder |
| `Job/Build` | yes, allowlisted job(s) | yes, validation build |
| `Job/Create` | no | yes, target folder only |
| `Job/Configure` | no | yes, target job/folder only |
| `Job/Delete` | no | only for explicit `--force-recreate` cleanup |
| `Overall/Administer`, Script Console, Credentials, Nodes, Plugins, unrestricted jobs | **no** | **no** |

Store the service account token in the project's encrypted CI config and in a
private mode-`0600` local env file when using the refresh/onboarding scripts.
Never pass tokens in argv, XML, backups, logs, prompts or tracked files. Run
`scripts/check-credential-hygiene.sh` (also in `scripts/verify-local.sh`) to
scan tracked files and validate example defaults; synthetic test fixtures are
allowed by path policy and matched values are never printed.

### Rotation and cleanup checklist

- [ ] **Jenkins service-account token:** create a replacement API token in
      Jenkins (it is shown once), update the project CI config via the
      authenticated API/UI and the private `0600` env file for local scripts.
      Verify the old token now returns `401`/is rejected using a private curl
      config (never argv), then verify `POST /api/v1/projects/:id/ci-config/test`
      and an exact-SHA validation build pass with the new token. Delete the old
      token and rotate the project webhook secret if it existed; if the token
      may have leaked, disable the account immediately.
- [ ] **Provider API key:** issue a new key at the provider, update the
      encrypted model/provider config, run a smoke completion/run, revoke the
      old key and confirm it fails. Confirm the key never appears in agent env,
      prompts, logs or tracked files.
- [ ] **GitHub App installation/private key (or local-only PAT):** rotate the
      App private key per `planning/DONE/fg-35-github-app-credentials/05_RUNBOOK.md`,
      verify a new token mint and audit event, then delete the old key/revoke
      the installation. For local-only PAT fallback, revoke the old PAT in
      GitHub, issue a replacement only if explicit local PAT mode is still
      needed, update the local `.env`/stored project token, verify the old PAT
      fails and the new one works, then restore `GITHUB_AUTH_MODE=app` and
      `ALLOW_PAT=false`. Never use PAT/shared-token mode for production.
- [ ] **Disposable smoke artifacts:** close disposable smoke PRs, delete their
      remote/local branches, remove disposable pilot projects/CI configs and
      webhook secrets through authorized admin paths, delete temporary Jenkins
      smoke jobs by exact name only (no broad cleanup), and remove local
      fixture/refresh/onboarding backup state if no longer needed:
      `${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-jenkins-pilot`,
      the refresh state dir and the onboarding backup dir.
- [ ] **Post-rotation verification and hygiene:** confirm old credentials fail,
      new credentials pass config test/build at the intended exact SHA, audit
      rows contain no secret values, local logs/history contain no tokens,
      `scripts/check-credential-hygiene.sh` is clean, and refresh state/private
      env files remain mode `0600` with no secrets committed.

Local disposable fixtures can be generated with
`scripts/jenkins/write-pilot-fixtures.sh`: it writes mode-`0600`
`fixtures.json` and `state.json`, redacts token fields and refuses PAT mode
unless `--allow-local-pat` or `ALLOW_LOCAL_PAT=1` is set.

## Stock Compose configuration

Root `docker-compose.yml` forwards the CI settings below to both `api` and
`manager` and gives `manager` `ENCRYPTION_KEY=${ENCRYPTION_KEY}` so
`ci_build_reconcile` can decrypt stored project Jenkins credentials. Set values
in the Compose env file (`.env`/`.env.local`) and restart `api` and `manager`;
no override file is required.

| Variable | Default | Notes |
|---|---|---|
| `CI_INTEGRATION_ENABLED` | `false` | Keep disabled until a project is configured for rollout. |
| `CI_ALLOW_PRIVATE_HOSTS` | `0` | Set `1` only for a trusted LAN/private Jenkins endpoint; sandbox egress stays disabled. |
| `CI_REQUEST_TIMEOUT_MS` | `15000` | Jenkins HTTP timeout, 1000..120000 ms. |
| `CI_MAX_RESPONSE_BYTES` | `1048576` | Bounded Jenkins API response size, 1024..10485760 bytes. |
| `CI_MAX_LOG_BYTES` | `1048576` | Bounded console log response size, 1024..10485760 bytes. |
| `CI_BUILD_TIMEOUT_SECONDS` | `3600` | Build timeout, 60..604800 seconds. |
| `CI_QUEUE_TIMEOUT_SECONDS` | `300` | Queue timeout, 10..86400 seconds. |
| `CI_RECONCILE_INTERVAL_SECONDS` | `30` | Manager polling interval, 5..3600 seconds. |
| `CI_TRIGGER_RATE_LIMIT_PER_MINUTE` | `20` | Per-project trigger limit, 1..1000 per minute. |

## Health signals

| Signal | Normal | Investigate |
|---|---|---|
| `ci_builds.status` | `queued` → `running` → `success` | Stuck `queued`/`running` beyond deadline; repeated `error` |
| `ci_audit_events` | project config/test, trigger/transition/webhook/log-read rows present (nullable ticket/build) | Missing actor, repeated rejections, secret in metadata, history deleted with ticket/build |
| `ci_webhook_deliveries` | unique `(project_id, delivery_id)` rows with outcomes | Duplicate delivery IDs not no-oping, unmatched deliveries not audited |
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

SELECT event_type, actor_type, actor_id, ticket_id, build_id, metadata, created_at
FROM ci_audit_events
WHERE project_id = :project_id
ORDER BY created_at DESC
LIMIT 50;

SELECT delivery_id, outcome, job_path, build_number, error_code, received_at
FROM ci_webhook_deliveries
WHERE project_id = :project_id
ORDER BY received_at DESC
LIMIT 20;

SELECT project_id, provider, base_url, default_job, check_name, required_check, enabled,
       (webhook_secret_encrypted IS NOT NULL) AS webhook_configured, updated_at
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
   rotate the project token. Verify `required_check` and the project
   `merge_require_checks`/`merge_checks_required` settings match the intended gate.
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
2. Do not delete `/app` data or broad-prune CI records; preserve `ci_builds`,
   `ci_audit_events` and `ci_webhook_deliveries` for incident review.
3. Escalate repeated: 401/403 from Jenkins, SSRF/host rejection, signature
   failures, or secret/redaction alarms. Rotate the Jenkins API token and
   generate a new project webhook secret (old secret invalidates immediately),
   update Jenkins and verify delivery before re-enabling.

## Rollback

1. Set `CI_INTEGRATION_ENABLED=false` in the backend/manager deployment and
   restart; existing provider checks and merge/canary paths continue.
2. Alternatively disable/delete the project CI config for the rollback scope.
3. If schema removal is required after all CI data is no longer needed, run
   `088_ci_jenkins_rollback.sql` through the migration rollback path; this drops
   only the CI config/build/audit/webhook-delivery tables/indexes and does not
   touch project repo or check tables.
4. Rotate/revoke the Jenkins service-account token if it may have leaked.

## Crash scenarios

| Crash point | Expected state | Recovery |
|---|---|---|
| After `ci_builds` insert before Jenkins trigger | `queued` row with no queue/build id | Reconciler/queued timeout marks error or retry creates idempotent trigger |
| After Jenkins trigger before queue id stored | Build may exist in Jenkins without local link | Reconcile by project/job/SHA or mark error after bound; manual retry dedupes active build |
| After webhook received before DB commit | Delivery row/event not acknowledged/applied | Jenkins retry or polling reconciles; retry hits `ci_webhook_deliveries` unique key and is idempotent |
| During log fetch | No raw log stored | Retry chunk from caller offset; redaction/bounds apply on every request |
| Manager restart with `running` builds | Rows remain `running` | Startup sweep resumes bounded polling; deadline maps stuck rows to error |

## Review evidence

| Check | Command / signal | Expected |
|---|---|---|
| Migration | `npm run test:integration -- ciJenkins` / migration tests | 088 apply, rollback, re-apply pass; no unrelated tables dropped |
| Auth scope | `npm test -- ciRoutes.test.js` | cross-project/ticket, role/grant and webhook rejection pass |
| Gate | `npm test -- mergeService.test.js autonomyGate.test.js` | pending/failure/missing block; success passes at exact SHA |
| Secret/log safety | `npm test -- ciRoutes.test.js ciConfigService.test.js` + agent `CiClientTest` | sentinel secrets absent; chunk bounds enforced |
| Secret rotation | config/test + webhook-secret rotate/clear routes + audit rows | token masked; webhook secret shown once, old secret immediately invalid, no plaintext in audit or reads |

## Do not

- Give Jenkins API tokens or admin credentials to the OpenCode child, sandbox,
  provider config, prompts or repository files.
- Allow arbitrary job names, URLs, Jenkins parameters or redirects from request
  input; only the project allowlist and fixed ticket/SHA parameters.
- Treat pending, aborted, unstable or failed Jenkins builds as green.
- Store raw Jenkins logs or expose them without redaction and size limits.
- Expect to read a webhook secret again or rely on a grace window; rotate and
  update Jenkins immediately, with polling as the fallback.
- Use broad Jenkins cleanup or migration rollback while CI data is still needed.
