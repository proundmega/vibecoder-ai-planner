# 01 — Requirements (fg-146)

## Problem

Local Jenkins cannot receive GitHub webhooks. Current refresh automation is
split between a repo-specific `jenkins-pr.sh` and a manually installed
`planner-test-refresh.sh`; it has limited multi-repo configuration, duplicate
prevention and log/error handling. New projects require hand-editing cron.

## Goals and non-goals

**Goals:** provide a tracked, config-driven local refresh tool and runbook that
polls GitHub for open PR/default-branch heads, triggers the configured Jenkins
job once per unseen SHA, skips already-built SHAs, locks against overlap, and
handles failures safely without secrets or inbound network exposure.

**Non-goals:** inbound webhook hosting/tunnels, replacing backend CI polling
reconciliation, desktop/chat alerting (`00` D1), or changing Jenkins job code.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Host has `curl`, `jq`, `gh`, `flock` and authenticated `gh` / Jenkins env file. | Tool must provide dependency checks or alternate implementation. | Script preflight tests and local host check. | open |
| A2 | Jenkins APIs expose build parameters for recent builds so duplicate `GIT_SHA` detection works. | Need a separate state file or Jenkins build description marker. | Live Jenkins parameter inspection and mock tests. | open |
| A3 | The configured Jenkins token has Job/Build and read permissions for the target jobs. | Refresh reports 403 and exits non-zero without silently dropping work. | Mock 403 test and runbook credential checklist. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Provide a tracked configurable refresh script/config format supporting multiple repos/jobs (`repo`, `job`, `baseBranch`, optional fixed parameters) and loading credentials from a private env file. | Script tests run against a fixture config with two repos and assert both candidate sets are processed with no credentials in argv/output. |
| FR2 | Poll open PR heads and default-branch head; trigger `buildWithParameters` once per new head SHA unless a recent Jenkins build already has matching `GIT_SHA`; skip active/duplicate (409) and respect per-SHA cooldown/state. | Mock Jenkins/GitHub tests cover new SHA, existing build skip, 409, second run no-op and old open PR behavior. |
| FR3 | Include overlap lock, bounded state file (atomic updates), transient retry/backoff with structured logs, and rotation/bounded log output; runbook documents cron/systemd install and removal. | Script tests cover concurrent lock, retry after 5xx/timeout, state retention, log redaction and install/remove commands in runbook. |
| FR4 | Pass fixed CI parameters plus PR URL/ref/base to Jenkins with CSRF crumb and session cookie; never pass arbitrary untrusted shell fragments from GitHub metadata. | Script test inspects encoded form parameters and rejects malicious ref values; cookie/crumb behavior asserted. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | No secrets in tracked files, logs, state or process argv; env file permissions checked and output redacted. | Tests install sentinel token and assert absence from stdout/stderr/files; script checks private file mode. |
| NFR2 | Local-only operation: no inbound listener or public IP required; polling/cron is the documented source of refresh. | Script has no server/listener; runbook states no webhook needed and backend reconcile remains authoritative. |
| NFR3 | Idempotent/concurrency-safe: one trigger per SHA, locked single instance per config, bounded state and log growth. | Tests simulate concurrent runs, repeat cycles and state-file trimming. |

## In scope

- Tracked script/config/example and unit/shell tests.
- Runbook for cron/systemd and multi-project onboarding.
- Migration of the existing `planner-test` example configuration.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | — |
| Database/migrations | None. | — |
| Frontend | None. | — |
| Agent/harness | None; backend trigger path remains independent. | — |
| Permissions/auth | Uses Jenkins/gh credentials from private env; no repo secrets committed. | Script redaction tests |
| Background jobs/external calls | New cron-facing local script calls GitHub/Jenkins outbound only. | Script tests + runbook |
| Downstream tickets | Replaces ad-hoc `planner-test-refresh.sh`; complements `fg-147` onboarding. | Cross-reference |
| Rollback | Remove cron/systemd entry and script; no data migration. | `02` Rollout |

## Out of scope

- Inbound webhook tunneling, alert integrations (`00` D1), Jenkins job creation
  (`fg-147`) and credential issuance (`fg-148`).

## Dependencies

- Depends on: `fg-140`, `fg-145`.
- Blocks: repeatable onboarding in `fg-147`.
