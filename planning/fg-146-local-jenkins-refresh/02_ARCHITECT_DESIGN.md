# 02 — Design (fg-146)

## Current state

`~/.config/opencode/jenkins-pr.sh` scans open PRs and triggers multibranch
`PR-<n>` jobs for one repo. A second local `planner-test-refresh.sh` polls
`planner-test` open PRs + master and triggers `job/planner-test` with
`GIT_SHA`, skipping builds already found in recent Jenkins parameters. The
logic is duplicated, cron entries are manual and error handling/logging is
minimal.

## Design

Add tracked `scripts/jenkins/refresh-projects.sh` and an example config file
(`scripts/jenkins/projects.example.conf`). Config rows define
`name|repo|job|baseBranch|ticketParam|jobRoot` semantics; the script reads a
private env file for `JENKINS_URL/USER/TOKEN` and uses `gh api` for
repositories/PR heads. For each candidate:

1. acquire per-config flock;
2. collect open PR heads and default branch head (bounded to 20 PRs);
3. inspect recent Jenkins builds' `GIT_SHA` parameters and bounded state file;
4. trigger `buildWithParameters` with fixed parameters and CSRF crumb/session
   cookie; no shell interpolation of GitHub metadata;
5. record SHA/state with atomic temp+rename; trim state/log bounds.

Transient 5xx/timeouts retry with bounded exponential backoff; 401/403/404 are
terminal with clear non-zero exit/log. Create `scripts/jenkins/README.md` as the
local refresh runbook with cron/systemd snippets and mode/permission
requirements; `fg-147` extends that file for onboarding.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Jenkins unavailable/5xx | curl status/timeout | Retry with backoff; leave state unrecorded so next tick retries | Check Jenkins/network; no rotation needed |
| Invalid token/403 | HTTP 403/401 | Exit non-zero with redacted message; no state update | Fix env file/token rotation |
| Duplicate/concurrent tick | Lock held or 409/recent build | Skip state/second trigger; test concurrency | None |
| Malicious ref/PR metadata | Validation rejects unsafe shell/refs; parameters URL-encoded | Reject candidate and log redacted warning | Inspect repo PR metadata |
| Partial state write | Temp file mismatch | Atomic rename + backup fallback | Remove corrupt state; next run re-evaluates builds |

## Security considerations

- Credentials live only in a 0600 env file outside git; never in argv, logs,
  state or config rows.
- Outbound-only local script; no inbound listener or public webhook requirement.
- Validate refs/URLs and URL-encode parameters; never eval GitHub content.
- Redact Jenkins token/URL userinfo if any curl error includes details.

## Rollout

Install script/config and run with `--dry-run` against one repo, compare
candidate decisions, install cron/systemd entry, observe one cycle, then remove
the old bespoke script/cron entries after parity. Rollback removes the cron
entry; no runtime schema changes.
