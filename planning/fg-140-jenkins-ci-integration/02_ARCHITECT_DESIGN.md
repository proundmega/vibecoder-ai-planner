# 02 — Design (fg-140)

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | partly | `backend/src/api/git.js`, `backend/src/api/harnessRuns.js`, `backend/src/services/GitProjectService.js` | Git credentials and publishes exist; no CI config, Jenkins broker, build storage, logs, webhook or CI check adapter |
| Database table/column | partly | `backend/src/migrations/056_agent_fleet.sql` (`provider_credentials`), `069_git_webhooks.sql`, `070_merge_queue.sql`, `084_autonomy_policy.sql`, `087_eval_harness.sql` | No project CI config, build records, project-level CI audit/events or webhook delivery replay table; next migration number is 088 |
| Frontend API client | partly | `frontend/src/api/git.ts`, `frontend/src/api/autonomy.ts`, `frontend/src/api/review.ts` | No typed CI configuration client; generated client is refreshed by the normal API generation step |
| Frontend view/component/route | partly | `frontend/src/views/ProjectDetail.vue`, `frontend/src/components/ProjectAutonomyPanel.vue`, `frontend/src/views/GitConnections.vue` | No project CI config panel; full build/log viewer is deferred (`00` D1) |
| Agent code | partly | `agent/src/main/java/com/vibecode/agent/AgentApp.java`, `service/ApiService.java`, `harness/HarnessTicketProcessor.java`, `harness/ReviewWorker.java`, `harness/AutoMergeClient.java` | Runtime API key/grant flow exists, but no Jenkins broker client or CI context wiring |

**Key insight:** extend both existing backend check gates and the existing
runtime-credential HTTP pattern rather than adding Jenkins credentials to agent
configuration. Reuse `encrypt`/`decrypt` from `backend/src/utils/crypto.js`,
`assertSafeBaseUrl` from `backend/src/providers/git/GitProvider.js`, and
`redactText`/`SecretRedactor` redaction patterns.

## Design summary

```
project owner/admin ── config/test routes ──┐
                                             v
worker runtime (trigger/retry) ── ticket CI routes ──> backend CI broker ──> Jenkins REST API
reviewer runtime (read-only) ─── ticket CI routes ──>  (secret stays here)  (job build/logs)
                                             │
Jenkins webhook (HMAC) ──────────────────────┤
                                             v
             project_ci_configs / ci_builds / ci_audit_events / ci_webhook_deliveries
                                             │
                   normalized Jenkins check ─┴─> MergeService / AutonomyGateService
                                                  (exact reviewed/head SHA)
```

- **Project config is separate from model credentials.** A project may have one
  Jenkins configuration stored in `project_ci_configs`, including `required_check`
  and `check_name`. The API token is write-only and encrypted. The optional
  webhook secret is backend-generated/rotated through its own endpoint, shown
  once in that response, stored encrypted and never readable again; rotation
  or clearing invalidates the prior secret immediately (no grace window;
  polling reconciles missed events). The agent receives only the broker route
  contract and uses its existing `X-API-Key` + `X-Agent-Runtime` identity;
  Jenkins credentials never enter `provider_config`, prompts, sandbox
  environment or the OpenCode child.
- **Backend owns Jenkins protocol details.** `JenkinsClient` validates URL and
  job path segments, calls `buildWithParameters` with fixed ticket parameters,
  resolves queue items to build numbers, polls build status/result and fetches
  `consoleText` in bounded chunks. Canceled/aborted/unstable outcomes map to
  non-success check results and fail closed.
- **Trigger idempotency is database-backed.** `ci_builds` has an active-build
  uniqueness rule and idempotency key. Publishing a harness head or a `worker`
  runtime retry triggers the allowlisted default job when enabled; workers may
  reuse an active build or create a new attempt after a terminal result, while
  `reviewer` runtimes are read-only and cannot trigger/retry. A failed old SHA
  never satisfies a new reviewed SHA.
- **Optional webhook accelerates status updates.** Jenkins may post HMAC-signed
  events to `/api/v1/ci/jenkins/webhook/:projectId`; reconciliation polling in
  the manager is the fallback. Each verified delivery, including an unmatched
  delivery, is persisted in `ci_webhook_deliveries` with a unique
  `(project_id, delivery_id)` replay key before applying it. Duplicate/replayed
  deliveries no-op; both paths update monotonic build state and append
  `ci_audit_events`; terminal states never regress.
- **Logs are a bounded read-through broker.** Logs are fetched on demand from
  Jenkins, chunked by offset/limit, redacted before returning, and never stored
  raw in application tables. Agent orchestration (not unrestricted model shell)
  feeds only a bounded redacted excerpt into fix/review context.
- **Check gate integration is part of the existing gates.** A configured,
  enabled Jenkins job contributes a check named `check_name` keyed by exact
  head SHA to `MergeService.gateChecks` and `AutonomyGateService.collectEvidence`.
  `merge_require_checks=false` still skips all merge check requirements
  (including Jenkins). With `merge_require_checks=true`, `required_check=true`
  unions `check_name` with `projects.merge_checks_required`; an empty explicit
  list keeps all-reported-checks mode and rejects a missing required Jenkins
  build. For autonomy, enabled `required_check=true` requires a successful
  Jenkins result at the exact reviewed SHA (`ci_not_green` otherwise) regardless
  of `merge_require_checks`, matching existing stricter provider-check
  evidence; `required_check=false` is informational unless `check_name` is also
  listed in `merge_checks_required`. Disabled/absent config leaves existing
  provider behavior unchanged.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · Backend broker with per-project encrypted config and fixed allowlisted jobs | Keeps secrets out of untrusted agent/sandbox; enforces auth, redaction, bounds and audit centrally; works without Jenkins GitHub plugin | Backend owns Jenkins HTTP details and a new migration | chosen |
| B · Give each runtime a Jenkins API token through `provider-config` | Fewer backend routes initially | Exposes Jenkins credentials to model/sandbox; impossible to restrict logs/jobs per request; high prompt-injection risk | rejected |
| C · Require Jenkins to post GitHub commit statuses only | Reuses existing Git-provider checks | Does not provide triggering or logs through the harness flow and couples users to a Jenkins GitHub plugin | rejected as primary; GitHub status remains optional external compatibility |
| D · Separate external CI gateway service | Strong isolation | New deployment/service and shared database contract; out of scope for this product flow | rejected for first delivery (`00` D3/D4) |

## Data model & migrations

```sql
CREATE TABLE project_ci_configs (
  project_id BIGINT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  provider VARCHAR(24) NOT NULL DEFAULT 'jenkins' CHECK (provider IN ('jenkins')),
  base_url TEXT NOT NULL,
  username TEXT NOT NULL,
  api_token_encrypted TEXT NOT NULL,
  webhook_secret_encrypted TEXT,
  webhook_secret_created_at TIMESTAMPTZ,
  allowed_jobs TEXT[] NOT NULL CHECK (cardinality(allowed_jobs) > 0),
  default_job TEXT NOT NULL,
  check_name TEXT NOT NULL DEFAULT 'jenkins',
  required_check BOOLEAN NOT NULL DEFAULT TRUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE ci_builds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  provider VARCHAR(24) NOT NULL DEFAULT 'jenkins' CHECK (provider IN ('jenkins')),
  job_path TEXT NOT NULL,
  check_name TEXT NOT NULL,
  head_sha TEXT NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  ref_name TEXT,
  idempotency_key TEXT NOT NULL,
  queue_id BIGINT,
  build_number BIGINT,
  build_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'success', 'failure', 'unstable', 'aborted', 'error')),
  error_code VARCHAR(64),
  error_message TEXT,
  triggered_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  triggered_by_runtime_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  last_polled_at TIMESTAMPTZ,
  UNIQUE (project_id, idempotency_key)
);
CREATE UNIQUE INDEX ci_builds_one_active_head
  ON ci_builds(project_id, job_path, head_sha)
  WHERE status IN ('queued', 'running');
CREATE INDEX ci_builds_ticket_created ON ci_builds(ticket_id, created_at DESC);

CREATE TABLE ci_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT REFERENCES tickets(id) ON DELETE SET NULL,
  build_id UUID REFERENCES ci_builds(id) ON DELETE SET NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('system', 'human', 'agent')),
  actor_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX ci_audit_events_project_created
  ON ci_audit_events(project_id, created_at DESC);
CREATE INDEX ci_audit_events_ticket_created
  ON ci_audit_events(ticket_id, created_at DESC)
  WHERE ticket_id IS NOT NULL;
CREATE INDEX ci_audit_events_build_created
  ON ci_audit_events(build_id, created_at DESC)
  WHERE build_id IS NOT NULL;

CREATE TABLE ci_webhook_deliveries (
  id BIGSERIAL PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  delivery_id TEXT NOT NULL,
  job_path TEXT,
  build_number BIGINT,
  head_sha TEXT,
  build_id UUID REFERENCES ci_builds(id) ON DELETE SET NULL,
  ticket_id BIGINT REFERENCES tickets(id) ON DELETE SET NULL,
  payload_sha256 CHAR(64) NOT NULL,
  outcome VARCHAR(16) NOT NULL DEFAULT 'received'
    CHECK (outcome IN ('received', 'applied', 'ignored', 'unmatched', 'failed')),
  error_code TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  UNIQUE (project_id, delivery_id)
);
CREATE INDEX ci_webhook_deliveries_project_received
  ON ci_webhook_deliveries(project_id, received_at DESC);
```

- Migration: `backend/src/migrations/088_ci_jenkins.sql`
- Rollback: `backend/src/migrations/088_ci_jenkins_rollback.sql`
- Backfill: none; new tables only. Register 088 after `087_eval_harness.sql` in
  the `SQL_FILES` array in `backend/src/migrations/apply.js`.
- Raw logs are not stored in these tables. `error_message` is bounded and
  redacted before persistence.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| `GET` | `/api/v1/projects/:projectId/ci-config` | JWT project member/owner/admin | — | masked config (`baseUrl`, username, allowed/default jobs, `checkName`, `requiredCheck`, enabled, `tokenConfigured`, `webhookConfigured`) | 401/403/404 |
| `PUT` | `/api/v1/projects/:projectId/ci-config` | JWT project owner/admin | config fields; API token optional on update and write-only; no webhook secret accepted | masked config | 400/403/409 |
| `DELETE` | `/api/v1/projects/:projectId/ci-config` | JWT project owner/admin | — | deleted/masked state; clears webhook secret | 403/404 |
| `POST` | `/api/v1/projects/:projectId/ci-config/test` | JWT project owner/admin | optional candidate config without storing it | `{ ok, message }` | 400/403/502 |
| `POST` | `/api/v1/projects/:projectId/ci-config/webhook-secret` | JWT project owner/admin | — | `{ webhookConfigured: true, secret }` plaintext secret returned only once; previous secret invalid immediately | 400/403/404 |
| `DELETE` | `/api/v1/projects/:projectId/ci-config/webhook-secret` | JWT project owner/admin | — | `{ webhookConfigured: false }`; delivery rejected until rotated | 403/404 |
| `POST` | `/api/v1/tickets/:ticketId/ci/builds` | Agent runtime (`worker`) + ticket grant; backend publish event | optional `{ job }`; SHA comes from ticket/head or validated body | created/reused build metadata | 400/403/404/409/502 |
| `GET` | `/api/v1/tickets/:ticketId/ci/builds` | Agent runtime (`worker`/`reviewer`) + grant; JWT member | `limit`, `offset` | configured flag + paginated builds | 400/403/404 |
| `GET` | `/api/v1/tickets/:ticketId/ci/builds/:buildId` | Same as list | — | normalized build status | 403/404 |
| `GET` | `/api/v1/tickets/:ticketId/ci/builds/:buildId/logs` | Same as list | `offset`, `limit` capped | `{ text, nextOffset, truncated }` redacted | 400/403/404/502 |
| `POST` | `/api/v1/ci/jenkins/webhook/:projectId` | HMAC signature + `X-Vibecode-Delivery` unique delivery id + configured secret | normalized Jenkins event | accepted/no-op (`duplicate`/`unmatched` explicit) | 400/401/404/409 |

Agent read responses expose only CI metadata/status/log excerpts. No endpoint
returns the Jenkins API token. The webhook secret appears only in the explicit
generation/rotation response once; config/test/read responses expose only
`webhookConfigured`, and rotation/clear invalidates the old secret immediately.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Jenkins unavailable/timeout | Network outage, dead host, slow build API | Connect/read timeout -> `CI_UNAVAILABLE`; build row `error` after reconciliation bound | Bounded timeouts, retry/backoff, fail-closed gate test; runbook recovery | Fix Jenkins/network, retry trigger; required check stays blocked |
| Duplicate/concurrent trigger | Two runtimes/requests trigger same project/job/SHA | Active-build unique index conflict | Transactional/idempotent lookup returns existing build; concurrency test | No action; inspect `ci_builds` if needed |
| Queue item never becomes a build | Jenkins queue stuck/canceled/removed | Poll deadline exceeded | Reconciler marks `error`/`aborted`; gate blocks; audit event; test with mock queue | Check Jenkins executor/queue; retry new build |
| Forged/replayed/out-of-order webhook | Bad signature, missing secret, duplicate delivery, stale event | Signature mismatch/404; persisted `ci_webhook_deliveries` unique `(project_id, delivery_id)`; terminal monotonic guard | Reject invalid signature before persistence; duplicate returns no-op; unmatched delivery persisted/audited; terminal state monotonic; tests | Rotate secret if spoofing suspected; polling reconciles missed events |
| Jenkins returns huge/secret log output | Verbose job logs, token echo, malicious repo | Size cap/redaction changed count | Chunk/limit/truncate; redact before response/prompt; never store raw; sentinel tests | Inspect audit/log-read event; no DB cleanup needed |
| SSRF/private-network target | Malicious config URL or redirect | Safe URL validation / redirect refusal | Private hosts require explicit deployment opt-in; revalidate redirects; tests | Correct project config; rotate credential if leaked |
| Config disabled/deleted mid-flow | Operator disables integration or rolls back | Config lookup null/disabled | Stop trigger, remove Jenkins check requirement; existing provider checks continue; test | Documented rollback in runbook |
| Reviewer/worker tries arbitrary job/build or reviewer retries | Missing grant, wrong role (reviewer trigger), wrong project, encoded path/job traversal | Route validation + runtime role/grant check | 403/400, no Jenkins call; tests for worker trigger, reviewer read/trigger-denial, traversal/job allowlist | Review audit event |

## Security considerations

- **Authentication/authorization:** config/test/webhook-secret routes require
  JWT and project owner/admin membership; ticket trigger/retry requires
  `verifyTokenOrAgent`, `requireRuntime('running')`, ticket project scope and
  the `worker` grant (or the backend publish path); ticket status/list/log
  reads allow `worker` or `reviewer` grants; reviewers cannot trigger/retry;
  no new role is added.
- **Secrets:** the Jenkins API token is write-only and encrypted with `encrypt`;
  config responses omit/mask it. The optional webhook secret is backend-
  generated/rotated through its own endpoint, encrypted at rest, returned once
  only in that response and invalid immediately on rotation/clear (no grace
  window). No other endpoint or response reveals either secret; `provider_config`
  and agent env/prompts never contain them.
- **Input validation:** Joi schemas validate URL/job/checkName/SHA/body sizes;
  job identifiers are validated segments and must be in `allowed_jobs`;
  fixed Jenkins parameters prevent provider/method/URL injection; webhook body
  bounded before HMAC parse.
- **SSRF/TLS:** reuse/extend `assertSafeBaseUrl`; allow loopback/private only
  when an explicit deployment flag permits local staging; reject userinfo,
  redirects to non-allowlisted targets, non-HTTP(S), and oversized responses;
  TLS verification on by default. Jenkins is reachable from backend/manager,
  not sandbox.
- **Log/data exposure:** fetch logs on demand; cap chunk/total bytes; redact
  configured Jenkins secret, general credential patterns, basic-auth-style
  URLs and PII via existing redaction helpers; never include raw logs in
  `harness_events`, prompts or errors; audit log-read calls.
- **Audit/rate limiting:** append-only `ci_audit_events` records project-level
  config changes/tests (ticket/build null), triggers, transitions, webhook
  outcomes including unmatched deliveries (ticket/build null or matched) and
  log reads without secrets; ticket/build FK deletion is `SET NULL` so audit
  history remains; bounded per-project trigger rate/concurrency and bounded
  list/log queries prevent abuse.

## Performance

- Expected load is one Jenkins trigger per published head and a few status/log
  reads per review/fix cycle. Reconcile sweeps run bounded batches and use
  indexed `(status, last_polled_at)`/project queries.
- List endpoints paginate (default/maximum limits); log responses default smaller
  than the maximum chunk; Jenkins HTTP calls use configured connect/read
  timeouts and do not hold database transactions across network calls.
- Credential/secret decryption happens only for an outbound Jenkins call; no
  secret caching in logs, responses or long-lived process config.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Jenkins job path contains folders/case-sensitive names | Wrong job/404 or path injection | Validate/escape each path segment; allowlist exact stored paths; test encoded slashes/traversal |
| Jenkins crumb session expires | Trigger returns 403 temporarily | Fetch/cache crumb, one refreshed retry; fail closed after retry; mock test |
| Jenkins build reports unstable/aborted | Gate could treat non-success as green | Map only `success` to green; all other results non-success; tests |
| New head arrives while old build is running | Old success could satisfy new review | Check keyed by exact head SHA; new publish creates/blocks new requirement; gate test |
| Webhook secret leaked via Jenkins config | Forged events | One-time reveal/rotation, HMAC constant-time, replay ID/dedupe, audit; least-privilege docs |
| Jenkins logs contain secrets from unrelated steps | Data exposure | Redaction + chunk cap + no raw persistence + audit; tests with sentinels |
| Existing projects rely on provider checks only | Regression in merge/canary | Feature flag default off; config absent returns empty Jenkins checks; `required_check`/`merge_require_checks`/`merge_checks_required` interactions tested; full existing regression suites |
| Webhook secret rotated/cleared while Jenkins still uses old secret | Missed events until Jenkins updated | Rotation response shows new secret once; old invalid immediately; polling fallback reconciles; runbook rotation procedure |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Credential storage and routes | Secret could leak to API/agent/prompt/errors or webhook secret lifecycle contradicts optional webhook | `backend/src/api/ci.js`, `backend/src/services/CiIntegrationService.js`; write-only/one-time/rotation/sentinel tests |
| SSRF/path encoding | Backend calls attacker-influenced URL/job | `backend/src/services/JenkinsClient.js`; URL/redirect/traversal tests |
| Gate exact-SHA behavior | Stale/pending CI could bypass merge/canary block or `required_check`/`merge_require_checks` interactions are ambiguous | `backend/src/services/MergeService.js`, `AutonomyGateService.js`; regression tests for requiredCheck true/false, merge_require_checks, merge_checks_required, old SHA/pending/failure |
| Idempotency/concurrency | Duplicate builds or wrong status after retry | migration indexes + `CiIntegrationService` transactions; concurrent/real-PG test |
| Log redaction/bounds | Prompt/log injection or huge payload | log route + `JenkinsClient`/redaction tests |
| Webhook security | Forged/replayed/unmatched events; audit cannot store project-level rows | `ci_webhook_deliveries` unique key, `ci_audit_events` nullable refs; signature/replay/unmatched/config-test audit tests |
| Agent integration | Secret leakage or agent bypass | `agent/src/main/java/...` tests; no secret in provider config |

## Rollout

1. Apply additive migration 088 and deploy backend/agent/frontend with
   `CI_INTEGRATION_ENABLED=false` (default); existing merge/autonomy paths unchanged.
2. Create a project-scoped Jenkins service account limited to the allowlisted
   job(s), configure config via API/panel, run `test` connection.
3. Enable the deployment flag for one disposable project; verify trigger,
   polling/webhook, fail-closed pending/failure gate, log redaction and audit.
4. Enable automatic trigger and worker retry / worker+reviewer read integration;
   monitor CI build rows, audit events, webhook deliveries and merge gate reasons.
5. Roll back by disabling the flag or deleting/disabling the project config;
   use migration rollback only when all CI rows are no longer needed.
