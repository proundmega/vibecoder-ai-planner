# Local Jenkins refresh runbook (fg-146)

`scripts/jenkins/refresh-projects.sh` is a tracked, outbound-only refresh
runner for repositories whose Jenkins has no public IP or inbound GitHub
webhook. It polls configured GitHub repositories with `gh api` and triggers the
configured Jenkins pipeline once per unseen head SHA.

No webhook endpoint, tunnel or inbound listener is involved. The backend CI
reconciler remains authoritative for build status and exact-SHA gate evidence;
this script only starts Jenkins builds.

## Prerequisites

- `curl`, `jq`, `gh`, `flock` and `awk` on the host.
- An authenticated `gh` session for the configured repositories.
- A private Jenkins env file, mode `0600` or `0400`:

  ```bash
  install -d -m 700 "$HOME/.config/opencode"
  install -m 600 /dev/null "$HOME/.config/opencode/jenkins.env"
  cat >> "$HOME/.config/opencode/jenkins.env" <<'EOF'
  JENKINS_URL=https://jenkins.example.internal
  JENKINS_USER=refresh-service
  JENKINS_TOKEN=replace-with-service-api-token
  EOF
  chmod 600 "$HOME/.config/opencode/jenkins.env"
  ```

  The script rejects group/other-readable env files and URLs containing
  whitespace or userinfo. Use a dedicated Jenkins service account with only
  the required Job/Build and read permissions for the configured jobs.
- A project config copied from `scripts/jenkins/projects.example.conf` to
  `~/.config/opencode/jenkins-projects.conf` (or passed with `--config`).
  Format:

  `name|repo|job|baseBranch|ticketParam|jobRoot|fixedParams`

  `jobRoot` defaults to `job/<job>` when empty. `ticketParam` sends an empty
  value unless `-` omits it; `fixedParams` is a semicolon-separated list of
  validated `KEY=value` parameters.

## Validate and dry-run

```bash
scripts/jenkins/refresh-projects.sh --check
scripts/jenkins/refresh-projects.sh --dry-run
```

`--check` validates dependencies, env-file permissions/credentials, config
rows and the Jenkins CSRF crumb endpoint. `--dry-run` polls GitHub/Jenkins
read APIs and logs which commits would trigger without starting builds or
updating state.

## Install cron

Use a five-minute poll in the operator's crontab:

```cron
*/5 * * * * JENKINS_REFRESH_LOG_FILE="$HOME/.local/state/vibecode-jenkins-refresh/refresh.log" /path/to/vibecoder-ai-planner/scripts/jenkins/refresh-projects.sh >>/dev/null 2>&1
```

The script locks each project (`$STATE_DIR/locks/<name>.lock`) so overlapping
ticks skip; it keeps bounded state (`$STATE_DIR/<name>.state`, last 500 SHA
entries by default) and rotates a configured log (`JENKINS_REFRESH_LOG_FILE`,
one `.1` backup, default limit 1 MiB). Log lines and errors redact the Jenkins
token, GitHub token env vars and URL userinfo; credentials never enter argv or
state.

## Install systemd user timer (optional)

```ini
# ~/.config/systemd/user/jenkins-refresh.service
[Unit]
Description=Local Jenkins refresh

[Service]
Type=oneshot
Environment=JENKINS_REFRESH_LOG_FILE=%h/.local/state/vibecode-jenkins-refresh/refresh.log
ExecStart=%h/src/vibecoder-ai-planner/scripts/jenkins/refresh-projects.sh
```

```ini
# ~/.config/systemd/user/jenkins-refresh.timer
[Unit]
Description=Poll GitHub and refresh local Jenkins

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now jenkins-refresh.timer
systemctl --user list-timers jenkins-refresh.timer
```

## Remove / rollback

```bash
# cron: remove the */5 * * * * refresh-projects.sh line
# systemd:
systemctl --user disable --now jenkins-refresh.timer
rm -f ~/.config/systemd/user/jenkins-refresh.service ~/.config/systemd/user/jenkins-refresh.timer
systemctl --user daemon-reload
```

Remove any copied config/state/log files if no longer needed:

```bash
rm -f "$HOME/.config/opencode/jenkins-projects.conf"
rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-jenkins-refresh"
```

Rollback removes the cron/systemd entry and script; it does not delete
Jenkins jobs or backend CI records. After the old ad-hoc scripts/cron entries
are removed, keep the private env file only with mode `0600` and rotate its
token if it was ever exposed.

## Runner behavior and safety

- Polls the configured base branch head plus up to 20 open PR heads.
- Inspects recent Jenkins build `GIT_SHA` parameters and local state; skips
  already-built, already-triggered, duplicate and `409` active builds.
- Sends `GIT_SHA`, `GIT_REF`, `BASE_BRANCH`, `PR_URL`, optional ticket param
  and fixed parameters with a CSRF crumb and session cookie using URL-encoded
  form data. GitHub-provided refs/URLs are validated and never eval'd.
- Retries transient Jenkins 5xx/timeout errors with bounded exponential
  backoff; 401/403/404 and other terminal errors exit non-zero without
  recording state so the next tick can retry after fixing credentials/network.
- If state is partially written, the atomic temp+rename update prevents a
  truncated file; removing a corrupt state file causes the next run to
  re-evaluate recent Jenkins builds safely.

## Project onboarding (fg-147)

Use `scripts/jenkins/onboard-project.sh` to create or update a parameterized
Pipeline-from-SCM job from a tracked `Jenkinsfile.example`:

```bash
scripts/jenkins/onboard-project.sh \
  --repo-url https://github.com/org/repo.git \
  --job my-project-ci \
  --branch main \
  --credentials-id <existing-jenkins-scm-credentials-id> \
  --jenkinsfile-path Jenkinsfile \
  --verify-command "node --check script.js" \
  --dry-run

scripts/jenkins/onboard-project.sh \
  --repo-url https://github.com/org/repo.git \
  --job my-project-ci \
  --branch main \
  --credentials-id <existing-jenkins-scm-credentials-id> \
  --jenkinsfile-path Jenkinsfile \
  --verify-command "node --check script.js" \
  --validation-sha <40-or-64-char-commit-sha>
```

The script is outbound-only (no webhook URL needed for local Jenkins), uses
the private `JENKINS_ENV_FILE` (`0600`/`0400`), backs up existing job XML
before mutation into `JENKINS_ONBOARD_BACKUP_DIR`, verifies the five fixed CI
parameters (`TICKET_ID`, `GIT_SHA`, `GIT_REF`, `BASE_BRANCH`, `PR_URL`), and
runs a bounded validation build that must report normalized `SUCCESS` for the
exact SHA. An existing non-Pipeline job is never deleted unless
`--force-recreate` is explicit. A failed update/validation restores the saved
backup when possible and logs the backup path for manual rollback.

### Onboarding checklist

- [ ] Create/derive the default branch (`--branch`) and ensure it exists in the
      provider; the job branch spec uses `*/<branch>`.
- [ ] Commit the repository `Jenkinsfile` based on
      `scripts/jenkins/Jenkinsfile.example`; keep the five fixed parameters,
      exact-SHA checkout, bounded timeout and optional `CI_SMOKE_FAIL` toggle.
- [ ] Use a Jenkins service-account token with Job/Create/Configure/Build and
      read permission for the target job/folder only; store it in the private
      `0600` `JENKINS_ENV_FILE` (never in the repo or command line).
- [ ] Connect the project repository in the backend and align the project
      `base_branch` (and any active repo-profile base branch) with the
      repository default branch.
- [ ] Configure the project CI config (`base_url`, `allowed_jobs` /
      `default_job`, token, test connection), verify `checkName` /
      `requiredCheck`, and run the backend CI test connection.
- [ ] Verify a repo-profile/profile check or configured `VERIFY_COMMAND` runs
      deterministically in Jenkins.
- [ ] Install the local Jenkins refresh cron/systemd timer from this runbook
      (`fg-146`), or confirm the backend reconcile path can reach Jenkins.
- [ ] Trigger a validation build with an exact SHA, verify Jenkins reports
      `SUCCESS`, check backend CI build/audit/gate evidence and logs, and
      confirm required-check gate status.
- [ ] Rotate/revoke any temporary onboarding credentials; clean up disposable
      smoke jobs/branches/PRs and retain the backup path only as needed.

### Rollback and cleanup

- Normal update/validation failure restores the saved XML backup automatically
  when Jenkins accepts it; if restore fails, re-upload the backup XML to
  `POST /job/<name>/config.xml` with a CSRF crumb and session cookie.
- For a job created by onboarding that should be removed, explicitly delete that
  exact job in Jenkins (or `POST /job/<name>/doDelete`); never use broad job or
  Docker cleanup.
- Remove any temporary onboarding repo branch/PR and rotate the Jenkins token
  if it was ever exposed. No backend database migration or rollback is needed.

### `planner-test` example

The local `planner-test` onboarding uses job `planner-test` (Pipeline from SCM,
branch `master`, Jenkinsfile path `Jenkinsfile`, retained SCM credentials id)
and a project `base_branch` aligned to `master`. The refresh row in
`projects.example.conf` polls `proundmega/planner-test` and triggers the job
with the five fixed parameters plus `CI_SMOKE_FAIL=false`. Keep the private
Jenkins env file mode `0600`; never commit its token.

## Troubleshooting

| Symptom | Check |
|---|---|
| `env file must be mode 0600 or 0400` | `chmod 600` the Jenkins env file; do not commit it. |
| `401`/`403` from Jenkins | Verify service-account token, Job/Build + read permission, and CSRF crumb access; rotate the token if leaked. |
| `404` job not found | Verify `jobRoot` matches Jenkins job/folder path and the job exists. |
| `5xx` / timeout | Script retries with backoff; confirm Jenkins/network; next cron tick retries because state was not updated. |
| No new triggers | Inspect state file and recent Jenkins builds; confirm `GIT_SHA` is a new head SHA and GitHub auth can list PRs. |
| Lock held | A previous tick is still running for that project; wait for it or inspect `$STATE_DIR/locks/<name>.lock`. |
| Onboarding job is not Pipeline | Back up existing config is written; rerun with `--force-recreate` only after reviewing the backup. |
| Missing fixed parameter | Re-run onboarding after updating the Jenkinsfile template/job XML; verify `TICKET_ID`, `GIT_SHA`, `GIT_REF`, `BASE_BRANCH`, `PR_URL`. |
| Validation build fails | Inspect Jenkins build/console for `CI_SMOKE_FAIL`, repository verification command or checkout branch mismatch; restore the backup if needed. |
