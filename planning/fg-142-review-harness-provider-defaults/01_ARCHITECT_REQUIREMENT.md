# 01 — Requirements (fg-142)

## Problem

`agent/docker-compose.yml` does not pass `REVIEW_HARNESS_MODE` or
`REVIEW_LEGACY_SHADOW` into the supervisor. Operators must use a private
override to select the fg-31 `ReviewWorker`; otherwise `opencode-go` reviewers
run the legacy direct chat path, which lacks the session header and repeatedly
fails reviews. The failure also writes noisy ticket messages.

## Goals and non-goals

**Goals:** forward the review-mode settings through Compose, document them, and
fail clearly without repeated ticket noise when the legacy reviewer is selected
for an `opencode`/`opencode-go` provider.

**Non-goals:** removing the legacy reviewer (`00` D1), changing provider
credentials, changing review prompts/findings, or enabling reviewer runtimes
without project grants.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `opencode`/`opencode-go` tool calls are supported by the OpenCode harness path, not the legacy direct chat client. | Provider compatibility would need an adapter instead of a mode gate. | Agent provider-mode unit tests and live pilot evidence. | open |
| A2 | Existing deployments may explicitly select `legacy` for non-OpenCode providers. | Forcing harness globally could regress other providers. | Default/legacy regression tests. | open |
| A3 | Compose environment forwarding is sufficient for the supervisor and all child runtimes. | A runtime-level config change is needed. | Compose test and supervisor env smoke. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `agent/docker-compose.yml` forwards `REVIEW_HARNESS_MODE` and `REVIEW_LEGACY_SHADOW` to `supervisor` with valid defaults, and `.env.example`/agent docs document the values. | Compose config test asserts both env entries and defaults; docs contain both names and allowed values. |
| FR2 | When the resolved provider is `opencode`/`opencode-go` and `REVIEW_HARNESS_MODE` is unset or `legacy`, the agent does not construct/call the incompatible legacy reviewer; it logs a bounded configuration warning and leaves review to the explicit harness mode without posting repeated failure messages. | Agent tests assert legacy processor is not built/called for these provider types and no repeated ticket error messages are posted; `opencode` mode still constructs `ReviewWorker`. |
| FR3 | Explicit `REVIEW_HARNESS_MODE=opencode` remains the supported path for OpenCode providers, including the CI context plumbing from `fg-140`. | Agent test asserts `ReviewWorker` receives `CiClient` and calls bounded CI context; live pilot runbook documents the setting. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | No credentials or secrets are added to Compose, docs or logs; warnings redact provider values. | Compose/secret tests and agent redaction tests pass. |
| NFR2 | Existing non-OpenCode providers and explicit legacy mode keep current behavior. | Existing `AgentApp`/`ReviewProcessor` regression tests pass unchanged. |

## In scope

- Agent Compose env forwarding, config/docs updates.
- `AgentApp`/provider-mode guard and focused tests.
- Runbook note for local Jenkins/OpenCode reviewers.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | — |
| Database/migrations | None. | — |
| Frontend | None. | — |
| Agent/harness | Reviewer selection and env propagation change; no new role or grant. | `AgentApp`, provider-mode tests |
| Permissions/auth | None beyond existing runtime grants. | Authority check unaffected |
| Background jobs/external calls | Prevents incompatible direct provider calls; harness reviewer uses existing OpenCode run path. | Agent logs/tests |
| Downstream tickets | Unblocks reliable live reviewer runs in `fg-149` and onboarding in `fg-147`. | Cross-reference only |
| Rollback | Revert Compose/env/doc and guard; explicit env selection remains available. | `02` Rollout |

## Out of scope

- Legacy reviewer removal and broader provider adapter work (`00` D1).

## Dependencies

- Depends on: `fg-31`, `fg-138`, `fg-140`.
- Blocks: `fg-149` reviewer context drill in stock Compose.
