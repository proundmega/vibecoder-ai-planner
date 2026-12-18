# 02 — Design (fg-147)

## Current state

`planner-test` onboarding was manual: a freestyle job with `*/master` branch
spec existed, the repo had no `master` branch, and the pipeline replacement
required reading `config.xml`, keeping the existing credentials id, deleting and
recreating the job, then manually reconciling the project base branch and repo
default branch. There is no tracked Jenkinsfile template or checklist.

## Design

Add:

- `scripts/jenkins/Jenkinsfile.example` (or `.templates/Jenkinsfile`):
  declarative pipeline with the five fixed string parameters, optional
  `CI_SMOKE_FAIL`, bounded timeout, checkout of `GIT_REF`/`GIT_SHA` when set,
  safe verification command (`node --check script.js` in the example), clear
  echo of parameters for diagnostics.
- `scripts/jenkins/onboard-project.sh`: inputs `--repo-url`, `--job`, `--branch`,
  `--credentials-id`, `--jenkinsfile-path`, `--verify-command`, `--dry-run`,
  `--force-recreate`; reads Jenkins URL/user/token from private env file; uses
  crumb + session cookie; exports existing config to a backup path; renders
  Pipeline XML; `POST createItem` or `config.xml`; verifies parameter list via
  `/job/<name>/api/json?tree=property[parameterDefinitions[name]]`.
  Never embeds token in XML/log; uses timeout and explicit error codes.
- Extend `scripts/jenkins/README.md` (created by `fg-146`) with the onboarding
  checklist: create repo Jenkinsfile and choose default branch; create/update
  job; configure project repo and branch/profile; configure CI
  config/test/checkName/requiredCheck; install refresh cron (`fg-146`); verify
  build/gate/logs/audit; cleanup/rotation.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Credentials id missing/wrong | Jenkins 400/403/404 | Validate job XML/config response; fail closed with redacted error | Fix Jenkins credentials id in env/config |
| Job exists as wrong class | update returns 500 | Back up config; require explicit `--force-recreate` to delete/recreate; otherwise abort | Review backup and rerun with force |
| Wrong branch/default branch | validation build fails checkout | Check repo default branch from provider and pass `--branch`; checklist requires project base branch match | Create/switch branch or set project override |
| Partial update/failure | script exits before write or after backup; restore path documented | Mock failure tests and backup restore command | Restore backup XML through Jenkins API |
| No public webhook | local Jenkins only | Outbound API onboarding; refresh cron documented; no inbound endpoint required | Use `fg-146` refresh |

## Security considerations

- Private env file mode checked; token only sent to configured HTTPS/allowlisted
  Jenkins URL; reject URL userinfo and redirects.
- Backup XML may include job settings referencing credentials ids but never
  plaintext tokens; redaction checks ensure no token in logs/files.
- Onboarding uses timeout and bounded response reads; no arbitrary script
  execution from repo content beyond configured verify command.

## Rollout

Create/verify sample Jenkinsfile on `planner-test` and one disposable job; run
script dry-run, create, update and idempotent rerun; record checklist and smoke
evidence. Roll back by restoring backed-up job XML and reverting repo
Jenkinsfile commit; no database changes.
