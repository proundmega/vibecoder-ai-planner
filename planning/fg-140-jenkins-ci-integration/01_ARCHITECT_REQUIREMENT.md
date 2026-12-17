# 01 — Requirements (fg-140)

## Problem

Projects using Jenkins cannot participate fully in the harness flow. The worker
can publish a PR and run sandbox verification, and `fg-36`/`fg-139` gates read
Git-provider checks, but there is no project-scoped way to trigger an
allowlisted Jenkins job for a ticket head SHA, reconcile queue/build results,
or read failure logs for a fix/review cycle. Handing a Jenkins admin token to
the OpenCode child or sandbox would turn an untrusted repository/model task into
Jenkins infrastructure access.

## Goals and non-goals

**Goals:** add an encrypted project Jenkins configuration, a backend-brokered
Jenkins client, idempotent ticket build triggers, build status reconciliation
and signed webhook handling, bounded redacted logs, integration with the
existing merge/autonomy checks, agent runtime access without Jenkins secrets,
and a minimal project settings UI.

**Non-goals:** full CI dashboard/log viewer (`00` D1), post-merge Jenkins
verification (`00` D2), non-Jenkins CI providers (`00` D3), custom job/pipeline
templates (`00` D4), retention dashboards (`00` D5), and arbitrary Jenkins
operations exposed to the model/sandbox (`00` D6).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | The target Jenkins offers job `buildWithParameters`, queue-item status, job build API and `consoleText`, plus optional CSRF crumbs. | The client needs a variant adapter or some Jenkins features must be disabled. | Mock HTTP contract tests and a disposable staging Jenkins run. | open |
| A2 | Jenkins is reachable from the backend/manager network, not from the sandbox. | The broker cannot complete calls without a new network boundary. | Compose/network preflight and staging smoke; never add Jenkins to sandbox egress. | open |
| A3 | Existing runtime identity/grants (`fg-54`) and project permission checks can authorize the ticket routes without a new role. | A new permission/role migration would be required. | Code audit of `agentRole` middleware and route tests. | open |
| A4 | Existing encryption and redaction helpers (`encrypt`/`decrypt`, `redactText`, `SecretRedactor`) cover Jenkins tokens and log sentinels. | A separate secret store/redactor is required before enabling logs. | Sentinel tests for API responses, audit rows, errors and log chunks. | open |
| A5 | Jenkins jobs can receive fixed parameters and optionally post a signed result webhook; polling remains sufficient when webhooks are unavailable. | Trigger/result correlation needs another operator integration step. | Mock/polling tests and webhook contract tests; runbook documents polling. | open |
| A6 | A least-privilege Jenkins service account can be limited to allowlisted jobs and log/build reads. | The integration cannot be enabled in a restrictive Jenkins installation. | Staging run with a job-scoped service account; runbook permission checklist. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A project owner/admin can create, read, update, test and delete one project-scoped Jenkins CI config (`baseUrl`, username, API token, allowed jobs, default job, check name, enabled). The token and webhook secret are encrypted at rest and never returned after write; updates can preserve the existing token. | Route/service tests cover create/read/update/delete, masked/omitted secrets, token-preserving update, invalid job/URL/check inputs, permission denial, encryption assertions and `test` connection errors. |
| FR2 | The backend Jenkins client validates the configured URL/paths, authenticates with username/API token, handles CSRF crumbs, triggers `buildWithParameters`, resolves the queue item to a build number and normalizes build status, with bounded timeouts and response sizes. | HTTP mock tests assert crumb fetch/retry, job path segment validation, fixed parameters, queue/build status mapping, redirect refusal, timeout/bounds and redacted upstream errors. |
| FR3 | When a project has enabled CI, publishing a harness PR/head automatically triggers the default allowlisted Jenkins job once per project/job/SHA; worker retry may request the same idempotently. The ticket create route rejects non-allowlisted jobs, malformed SHAs, foreign tickets and duplicate active triggers. | Service/route tests and real-PG integration test cover auto-trigger wiring, manual retry, allowlist enforcement, same-SHA dedupe, concurrent trigger race and stale/foreign SHA handling. |
| FR4 | Build status is reconciled through queue/build polling and an optional signed Jenkins webhook. Events are project-scoped, idempotent and monotonic; stale or out-of-order events cannot regress a terminal build, and list/detail reads expose normalized status without leaking tokens. | Mock Jenkins and webhook tests cover pending/pass/failure/aborted transitions, signature rejection, duplicate delivery, stale event, missing build reconciliation, pagination and error mapping. |
| FR5 | `GET /tickets/:ticketId/ci/builds/:buildId/logs?offset=&limit=` returns bounded chunks of a ticket-linked Jenkins build's console output with `nextOffset`/`truncated`, redacting configured credentials and credential-shaped values; logs are fetched on demand, not stored raw. | Route/service tests cover offset chunking, size caps, redaction sentinels, foreign build/ticket 404, Jenkins error mapping and that stored `ci_builds`/events contain no raw log text. |
| FR6 | When a project's Jenkins config is enabled and its check is configured as required, the merge and autonomy gates include the Jenkins build result for the exact reviewed/merged head SHA as a check. Missing, pending, failed, aborted or unstable Jenkins builds block merge/autonomy; success passes; disabling/removing config restores existing provider-only behavior. | `mergeService`/`autonomyGate` tests cover green/pending/failure/missing/old-SHA checks, gate blocking with no queue entry, unchanged provider-only tests and disabled-config bypass/removal. |
| FR7 | Worker and reviewer runtimes use existing runtime credentials and project/ticket grants to call the broker routes (retry trigger, status/list, logs) and receive bounded redacted status/log excerpts for fix/review context. Jenkins credentials never enter the agent environment, provider config, prompt or sandbox. | Agent MockWebServer tests and backend route tests cover authenticated trigger/status/log calls, role/grant denial, unavailable-CI skip, bounded excerpt injection and absence of Jenkins token in agent responses/requests. |
| FR8 | A project settings config panel lets an owner/admin manage Jenkins URL, username, write-only token, allowed/default job, check name and enabled state, run test connection, and see masked configured status; non-authorized members see read-only/denied state and no secrets. | Component tests cover load/edit/save/test/delete, masked token preservation, validation errors, permission states and API payloads; frontend typecheck/build/contract tests pass. |
| FR9 | Config changes, triggers, status transitions, webhook outcomes and log reads write append-only project/ticket audit rows/events with actor, runtime, job, SHA and build identifiers but no credentials or raw logs. | Service/route tests assert audit rows and structured events for each action, actor derivation from credentials and secret absence. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Jenkins secrets are treated as high-risk credentials: encrypted at rest, omitted/masked in every API/agent/log/error response, redacted from logs, and never given to the OpenCode child or sandbox. | Sentinel secret tests across config API, ticket routes, agent client, audit rows, logs and failure messages; static/grep check confirms no token env/prompt wiring. |
| NFR2 | Outbound Jenkins calls are SSRF-safe and fail closed: safe URL/host validation with private-network opt-in, no arbitrary redirect target, TLS verification, bounded timeouts/response sizes and path encoding that rejects traversal. | Mock URL/redirect tests for loopback/private/metadata addresses, encoded slash/traversal, TLS/redirect refusal, timeout and oversized response. |
| NFR3 | Authorization is server-derived: config routes require project owner/admin; ticket routes require a running runtime with the matching project/ticket role grant; webhook events require valid per-project signature and replay protection; no caller-supplied project/job/URL can escape scope. | Route/middleware tests cover cross-project/ticket denial, revoked/wrong-role runtime, arbitrary job/URL rejection, bad/missing/replayed webhook signature and human/agent forbidden paths. |
| NFR4 | Trigger, reconciliation and webhook processing are idempotent and crash-safe: one active build per project/job/SHA, bounded retries/backoff, stuck queue/outage transitions to a terminal error, and no duplicate Jenkins queue entries after recovery. | Concurrent trigger test, reconciler restart/stale-row test, Jenkins 5xx/timeout recovery test and duplicate/out-of-order webhook test against real PG where persistence is involved. |
| NFR5 | Requests and storage stay bounded: log chunks/pages and HTTP bodies have explicit caps, build/event lists paginate, reconcile batches are bounded, and per-project trigger concurrency/rate limits prevent abuse. | Unit tests enforce max offsets/limits/body sizes, batch caps and rate-limit rejection; response-size assertions on log/status endpoints. |
| NFR6 | Additive migration 088 plus rollback is registered after 087; a deployment feature flag defaults off; existing projects without CI config behave identically; rollback drops only CI tables/indexes and disabling the flag/config stops triggers/gates. | Migration apply/rollback/re-apply real-PG test, feature-flag default test, existing merge/autonomy regression suites and disable/rollback route/service tests. |

## In scope

- Backend config/CRUD/test, Jenkins HTTP client, trigger/reconcile/webhook/logs routes, audit/events, merge/autonomy gate adapter and migration 088.
- Java agent broker client and worker/reviewer/review-fix context wiring without secret exposure.
- Minimal project settings CI config panel and typed frontend API client.
- Operational runbook for Jenkins service-account setup, webhook, recovery and rollback.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New project CI config, ticket CI build/status/log routes, signed Jenkins webhook and agent-readable CI summary/excerpt; OpenAPI/client regenerated. | `backend/src/api/ci.js`, `frontend/src/api/generated/**` |
| Database/migrations | Additive `088_ci_jenkins.sql` + rollback: `project_ci_configs`, `ci_builds`, `ci_build_events` with indexes/checks; register after 087. | `backend/src/migrations/apply.js`, migration tests |
| Frontend | New project CI config panel in project detail/settings plus typed `api/ci.ts`; full build/log dashboard deferred (`00` D1). | `ProjectCiPanel.vue`, `ProjectDetail.vue` |
| Agent/harness | Java broker client and orchestration/download of bounded redacted status/log context; no new role or Jenkins secret in agent config. | `agent/src/main/java/com/vibecode/agent/...` |
| Permissions/auth | Reuse project owner/admin permission patterns for config and existing node/runtime/grant middleware for ticket routes; webhook HMAC secret per project. | `agentRole.js`, `permissions.js`, route tests |
| Background jobs/external calls | Backend/manager bounded Jenkins reconcile sweep and outbound HTTP calls; automatic trigger from harness publish; no sandbox network access to Jenkins. | `CiBuildReconciler`, `Manager` job tests |
| Downstream tickets | Extends `fg-36` check gate and `fg-139` autonomy/final-diff evidence; does not alter their queue, actor or canary contracts. | `MergeService`, `AutonomyGateService`, regression tests |
| Rollback | Set feature flag off / disable or delete project CI config; migration rollback drops only 088 objects; no Jenkins calls or gate changes when disabled. | `05_RUNBOOK.md`, migration rollback test |

## Out of scope

- CI dashboard/log viewer UI, post-merge Jenkins verification, other CI providers, custom Jenkins job templates and model-callable arbitrary Jenkins tools — see `00` → Deferred register.

## Dependencies

- Depends on: `fg-35` (secret handling patterns), `fg-36` (check/merge queue), `fg-54` (runtime identity/grants), `fg-139` (autonomy gate).
- Blocks: no committed suite; `fg-36`/`fg-139` consume this check source without contract changes.
