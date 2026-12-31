# 02 — Design (fg-142)

## Current state

`ReviewMode.fromEnvironment()` defaults to `legacy`. `AgentApp.configureReviewers`
constructs the legacy `ReviewProcessor` whenever `supportsLegacyProvider` is
true; for `opencode-go` this becomes true whenever a custom base URL is present,
even though the direct chat client lacks the required OpenCode Go session
header. `agent/docker-compose.yml` does not pass `REVIEW_HARNESS_MODE`, so the
pilot used a private override to run `ReviewWorker`.

## Design

- Add `REVIEW_HARNESS_MODE=${REVIEW_HARNESS_MODE:-legacy}` and
  `REVIEW_LEGACY_SHADOW=${REVIEW_LEGACY_SHADOW:-false}` to the supervisor env
  allowlist in `agent/docker-compose.yml`; document in `.env.example`, agent
  docs and the fg-140 runbook.
- In reviewer construction, treat `opencode`/`opencode-go` as harness-only:
  do not build the legacy `ReviewProcessor` for these provider types. If the
  mode is legacy/unset, log a single bounded warning explaining
  `REVIEW_HARNESS_MODE=opencode` is required; do not retry or post ticket
  failure messages. With `REVIEW_HARNESS_MODE=opencode`, construct
  `ReviewWorker` as today (including `CiClient`).
- Keep non-OpenCode providers on the existing default/legacy behavior.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Mode not forwarded | Reviewer runs legacy path and logs configuration warning | Compose env assertion + `AgentApp` selection test | Set `REVIEW_HARNESS_MODE=opencode` in env file and restart supervisor |
| Incorrect mode value | Startup configuration error | Existing `ReviewMode.fromEnvironment` validation test | Correct to `legacy` or `opencode` |
| Legacy provider selected with OpenCode | No repeated 400 ticket messages; warning log only | Agent selection tests | Switch mode to `opencode` |

## Security considerations

- No provider key/token is printed in the warning; redact messages through the
  existing redaction registry.
- Mode selection does not grant review authority; project/runtime grants remain
  enforced by the backend.
- Do not add review mode secrets to `agent.ini`.

## Rollout

Merge disabled-default env forwarding plus harness-only guard; enable
`REVIEW_HARNESS_MODE=opencode` in pilot/production env files for OpenCode
providers, restart the supervisor, and verify a review attempt completes
without legacy error messages. Roll back by reverting the guard/env change;
OpenCode review then remains manually selectable via env.
