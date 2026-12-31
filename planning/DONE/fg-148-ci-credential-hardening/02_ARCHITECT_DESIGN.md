# 02 — Design (fg-148)

## Current state

The local pilot `.env.local` uses `GITHUB_AUTH_MODE=pat`/`ALLOW_PAT=true`, a
long-lived GitHub PAT and the shared Jenkins `thinkpad` token. `fg-35` already
implements GitHub App installation tokens, and `fg-140` encrypts project
Jenkins tokens and keeps them out of agent config. Example docs still make
PAT/local mode easy to copy.

## Design

- Update `.env.example` defaults to `GITHUB_AUTH_MODE=app`, `ALLOW_PAT=false`
  with commented local-only PAT override; add a Jenkins service-account
  permission matrix and dedicated token guidance to the fg-140 runbook and
  README/AGENTS onboarding.
- Add `scripts/check-credential-hygiene.sh`:
  scan tracked files (`git ls-files`) for forbidden `.env*`/private keys and
  credential-shaped tokens (AWS keys, GitHub `ghp_/gho_/ghs_/ghu_`, OpenCode
  `oc_sk_`/`oc_s`, Jenkins API token patterns) while excluding synthetic test
  fixtures via explicit test-path/known-placeholder policy; validate example
  config safe defaults; print only file/line/rule, never matched value; exit
  non-zero on findings. Wire to local verification docs/workflow as practical.
- Add rotation/cleanup checklist and `scripts/jenkins/write-pilot-fixtures.sh`
  for disposable local pilot fixture/state JSON: it requires an explicit
  `--allow-local-pat` flag or `ALLOW_LOCAL_PAT=1` before PAT/local mode, writes
  the fixture file with mode `0600` (`umask 077` + `chmod 600`), and prints
  only redacted token fields (never raw token/secret values).
- Tests use temporary git repos/sentinels to prove clean pass, real-looking
  finding, test-fixture allowance, fixture-writer refusal/opt-in, file mode and
  redaction.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Real token committed | Hygiene script finding or CI secret guard | Fail locally/CI; remove/rotate token; do not print value | Rotate token/PAT and clean git history if needed |
| False positive on synthetic fixture | Script finding in test path | Explicit allowlist/placeholder rules; tests cover clean repo | Refine fixture marker, not bypass globally |
| PAT fallback accidentally enabled | Env docs/config test | Default app/ALLOW_PAT=false; `write-pilot-fixtures.sh` refuses PAT without explicit opt-in | Set explicit local flag only for disposable stack |
| Rotation missed in Jenkins | Old token still accepted during post-rotation check | Checklist verifies old token 401 and new token build succeeds | Revoke old token and update project config |

## Security considerations

- Hygiene output never includes secret substrings; only path/line/rule.
- Dedicated least-privilege Jenkins users limit blast radius; rotation/revocation
  is mandatory for any suspect token.
- GitHub App installation tokens short-lived and repo-scoped; PAT remains
  explicit local-only fallback gated on both backend and agent flags.
- Provider keys and Jenkins tokens remain encrypted at rest; docs/examples use
  placeholders only.

## Rollout

Land docs/default changes and hygiene script/tests first; run hygiene check on
the repo and fix any real findings separately; update operator profile to
GitHub App + dedicated Jenkins users, rotate existing test credentials, and
verify old credentials fail. Roll back by reverting docs/script defaults; App/PAT
runtime flags remain backward compatible.
