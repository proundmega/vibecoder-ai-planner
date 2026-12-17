# 02 — Design (fg-140)

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | partly | `backend/src/api/git.js`, `backend/src/api/harnessRuns.js`, `backend/src/services/GitProjectService.js` | Git credentials and publishes exist; no CI config, Jenkins broker, build storage, logs, webhook or CI check adapter |
| Database table/column | partly | `backend/src/migrations/056_agent_fleet.sql` (`provider_credentials`), `070_merge_queue.sql`, `084_autonomy_policy.sql`, `087_eval_harness.sql` | No project CI config or `ci_builds`/`ci_build_events`; next migration number is 088 |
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
worker/fixer runtime ── ticket CI routes ──> backend CI broker ──> Jenkins REST API
        (runtime key + grant)                │  (secret stays here)  (job build/logs)
                                             │
Jenkins webhook (HMAC) ──────────────────────┤
                                             v
                         project_ci_configs / ci_builds / ci_build_events
                                             │
                   normalized Jenkins check ─┴─> MergeService / AutonomyGateService
                                                  (exact reviewed/head SHA)
```

- **Project config is separate from model credentials.** A project may have one
  Jenkins configuration stored in `project_ci_configs`, with the API token and
  webhook secret encrypted. The agent receives only the broker route contract
  and uses its existing `X-API-Key` + `X-Agent-Runtime` identity; Jenkins
  credentials never enter `provider_config`, prompts, sandbox environment or
  the OpenCode child.
- **Backend owns Jenkins protocol details.** `JenkinsClient` validates URL and
  job path segments, calls `buildWithParameters` with fixed ticket parameters,
  resolves queue items to build numbers, polls build status/result and fetches
  `consoleText` in bounded chunks. Canceled/aborted/unstable outcomes map to
  non-success check results and fail closed.
- **Trigger idempotency is database-backed.** `ci_builds` has an active-build
  uniqueness rule and idempotency key. Publishing a harness head automatically
  triggers the default job when enabled; explicit ticket retries reuse an
  active build or create a new attempt after a terminal result. A failed old
  SHA never satisfies a new reviewed SHA.
- **Optional webhook accelerates status updates.** Jenkins may post HMAC-signed
  events to `/api/v1/ci/jenkins/webhook/:projectId`; reconciliation polling in
  the manager is the fallback. Both update monotonic build state and append
  `ci_build_events`; terminal states never regress.
- **Logs are a bounded read-through broker.** Logs are fetched on demand from
  Jenkins, chunked by offset/limit, redacted before returning, and never stored
  raw in application tables. Agent orchestration (not unrestricted model shell)
  feeds only a bounded redacted excerpt into fix/review context.
- **Check gate integration is part of the existing gates.** A configured,
  enabled Jenkins job contributes a check keyed by exact head SHA to
  `MergeService.gateChecks` and `AutonomyGateService.collectEvidence`. Missing,
  pending or failed Jenkins evidence blocks required gates; no CI config means
  existing Git-provider behavior is unchanged.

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
  webhook_secret_encrypted TEXT NOT NULL,
  allowed_jobs TEXT[] NOT NULL CHECK (cardinality(allowed_jobs) > 0),
  default_job TEXT NOT NULL,
  check_name TEXT NOT NULL DEFAULT 'jenkins',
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

CREATE TABLE ci_build_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  build_id UUID NOT NULL REFERENCES ci_builds(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  event_type VARCHAR(48) NOT NULL,
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('system', 'human', 'agent')),
  actor_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX ci_build_events_ticket_created ON ci_build_events(ticket_id, created_at DESC);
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
| `GET` | `/api/v1/projects/:projectId/ci-config` | JWT project member/owner/admin | — | masked config (`baseUrl`, username, allowed/default jobs, checkName, enabled, `configured`) | 401/403/404 |
| `PUT` | `/api/v1/projects/:projectId/ci-config` | JWT project owner/admin | config fields; token optional on update; write-only secret | masked config | 400/403/409 |
| `DELETE` | `/api/v1/projects/:projectId/ci-config` | JWT project owner/admin | — | deleted/masked state | 403/404 |
| `POST` | `/api/v1/projects/:projectId/ci-config/test` | JWT project owner/admin | optional candidate config without storing it | `{ ok, message }` | 400/403/502 |
| `POST` | `/api/v1/tickets/:ticketId/ci/builds` | Agent runtime (worker) + ticket grant | optional `{ job }`; SHA comes from ticket/head or validated body | created/reused build metadata | 400/403/404/409/502 |
| `GET` | `/api/v1/tickets/:ticketId/ci/builds` | Agent runtime (worker/reviewer) + grant; JWT member | `limit`, `offset` | configured flag + paginated builds | 400/403/404 |
| `GET` | `/api/v1/tickets/:ticketId/ci/builds/:buildId` | Same as list | — | normalized build status | 403/404 |
| `GET` | `/api/v1/tickets/:ticketId/ci/builds/:buildId/logs` | Same as list | `offset`, `limit` capped | `{ text, nextOffset, truncated }` redacted | 400/403/404/502 |
| `POST` | `/api/v1/ci/jenkins/webhook/:projectId` | HMAC signature + replay id | normalized Jenkins event | accepted/no-op | 400/401/404/409 |

Agent read responses expose only CI metadata/status/log excerpts. No endpoint
returns the Jenkins API token or full raw webhook secret after creation/rotation.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Jenkins unavailable/timeout | Network outage, dead host, slow build API | Connect/read timeout -> `CI_UNAVAILABLE`; build row `error` after reconciliation bound | Bounded timeouts, retry/backoff, fail-closed gate test; runbook recovery | Fix Jenkins/network, retry trigger; required check stays blocked |
| Duplicate/concurrent trigger | Two runtimes/requests trigger same project/job/SHA | Active-build unique index conflict | Transactional/idempotent lookup returns existing build; concurrency test | No action; inspect `ci_builds` if needed |
| Queue item never becomes a build | Jenkins queue stuck/canceled/removed | Poll deadline exceeded | Reconciler marks `error`/`aborted`; gate blocks; audit event; test with mock queue | Check Jenkins executor/queue; retry new build |
| Forged/replayed/out-of-order webhook | Bad signature, duplicate delivery, stale event | Signature mismatch/event ID conflict/terminal monotonic guard | Reject 401; dedupe event; terminal state monotonic; tests | Rotate secret if spoofing suspected |
| Jenkins returns huge/secret log output | Verbose job logs, token echo, malicious repo | Size cap/redaction changed count | Chunk/limit/truncate; redact before response/prompt; never store raw; sentinel tests | Inspect audit/log-read event; no DB cleanup needed |
| SSRF/private-network target | Malicious config URL or redirect | Safe URL validation / redirect refusal | Private hosts require explicit deployment opt-in; revalidate redirects; tests | Correct project config; rotate credential if leaked |
| Config disabled/deleted mid-flow | Operator disables integration or rolls back | Config lookup null/disabled | Stop trigger, remove Jenkins check requirement; existing provider checks continue; test | Documented rollback in runbook |
| Reviewer/worker tries arbitrary job/build | Missing grant, wrong project, encoded path/job traversal | Route validation + runtime grant check | 403/400, no Jenkins call; tests for traversal/job allowlist | Review audit event |

## Security considerations

- **Authentication/authorization:** config routes require JWT and project
  owner/admin membership; ticket routes require `verifyTokenOrAgent`,
  `requireRuntime('running')`, ticket project scope and runtime grant
  (`worker` for trigger, `worker`/`reviewer` for reads); no new role is added.
- **Secrets:** Jenkins username/API token and webhook secret are encrypted with
  `encrypt`; API responses mask or omit them; create/rotate is the only secret
  reveal path; `provider_config` and agent env/prompts never contain them.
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
- **Audit/rate limiting:** append-only `ci_build_events` records config
  changes, triggers, transitions, webhook outcomes and log reads without
  secrets; bounded per-project trigger rate/concurrency and bounded list/log
  queries prevent abuse.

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
| Existing projects rely on provider checks only | Regression in merge/canary | Feature flag default off; config absent returns empty Jenkins checks; full existing regression suites |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Credential storage and routes | Secret could leak to API/agent/prompt/errors | `backend/src/api/ci.js`, `backend/src/services/CiIntegrationService.js`; sentinel tests |
| SSRF/path encoding | Backend calls attacker-influenced URL/job | `backend/src/services/JenkinsClient.js`; URL/redirect/traversal tests |
| Gate exact-SHA behavior | Stale/pending CI could bypass merge/canary block | `backend/src/services/MergeService.js`, `AutonomyGateService.js`; regression tests for old SHA/pending/failure |
| Idempotency/concurrency | Duplicate builds or wrong status after retry | migration indexes + `CiIntegrationService` transactions; concurrent/real-PG test |
| Log redaction/bounds | Prompt/log injection or huge payload | log route + `JenkinsClient`/redaction tests |
| Webhook security | Forged/replayed events | signature/replay tests |
| Agent integration | Secret leakage or agent bypass | `agent/src/main/java/...` tests; no secret in provider config |

## Rollout

1. Apply additive migration 088 and deploy backend/agent/frontend with
   `CI_INTEGRATION_ENABLED=false` (default); existing merge/autonomy paths unchanged.
2. Create a project-scoped Jenkins service account limited to the allowlisted
   job(s), configure config via API/panel, run `test` connection.
3. Enable the deployment flag for one disposable project; verify trigger,
   polling/webhook, fail-closed pending/failure gate, log redaction and audit.
4. Enable automatic trigger and agent retry/read integration; monitor CI build
   rows/events and merge gate reasons.
5. Roll back by disabling the flag or deleting/disabling the project config;
   use migration rollback only when all CI rows are no longer needed.
