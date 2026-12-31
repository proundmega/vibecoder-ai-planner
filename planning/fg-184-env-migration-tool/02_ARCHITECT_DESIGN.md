# 02 — Design (fg-184)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`). Delete sections that do not apply;
> do not leave placeholders.

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | No (not applicable) | checked `backend/src/api`, `backend/src/services` | Deployment tooling is intentionally script-only; no API surface needed. |
| Database table/column | No | checked `backend/src/migrations` | No persistence required for local env files. |
| Frontend API client/view | No | checked `frontend/src` | Tool runs on deployment host before Compose. |
| Agent code | No Java change | checked `agent/src/main` and `agent/scripts` | Agent runtime reads env through Compose; only package/deploy artifacts change. |
| Deployment packaging | Yes | `scripts/build-deploy-package.js`, `scripts/deploy-templates/`, `.env.example`, `agent/.env.example` | Packages ship `.env.example` but no env merge tool; `deploy.sh` only checks `.env` exists. |
| Compose env policy | Partial | `docker-compose.yml`, `agent/docker-compose.yml` | No generic check that interpolated vars are documented or new hardcoded operator flags are rejected. |

**Key insight:** This is an infrastructure/scripting change. The deployment
package is generated from tracked Compose/env templates, so one portable Bash
tool plus one Node policy checker covers both server and agent without adding a
runtime dependency to deployment hosts.

## Design summary

`scripts/env-migrate.sh` is a Bash 4+ script copied into each generated package
directory. It reads the new `.env.example` template and an existing `.env`
line-by-line without `source`/`eval`. Active assignments are parsed strictly as
`KEY=VALUE` (optional leading whitespace); blank/comment lines are preserved
from the template. Values are stored as raw text after the first `=` so quotes,
spaces, `=`, `#` and escaped characters round-trip unchanged.

The merge output starts from the new template in order. For every active
template key, if the target already defines it, the value text is copied onto
the template line (keeps new comments/order); otherwise the template line is
kept as the added default. Target active keys absent from the active template
are appended once under a clearly marked preserved-keys section and reported as
warnings. Commented template examples do not become active automatically. If
the target has no missing template keys, preview/check report up to date and
`--write` is a no-op; this avoids churn and preserves backups only for real
migrations.

The CLI is dry-run by default. `--diff` adds kept-key details, `--check` is a
quiet-ish drift gate (exit 1 when template keys are missing, exit 2 on errors),
and `--write` writes to a same-directory `mktemp` file, chmods 0600, creates a
timestamped backup (also 0600 unless `--no-backup`), then atomically `mv`s the
temp file over the target. Symlinks and duplicate active keys fail closed.
Secret-like key values are replaced with `[REDACTED]` in all human output; the
script never prints file contents or literal values in errors.

Generated package integration: `build-deploy-package.js` adds
`server/env-migrate.sh` and `agent/env-migrate.sh` with mode 0755. Each
`deploy.sh` runs the tool with `--check` before `compose pull/up`; when exit 1,
it prints a warning with `./env-migrate.sh --diff` and `--write` commands and
continues deployment (no silent rewrite). Other errors abort. Package README
documents keeping `.env`/`agent.ini`, migrating, and then deploying; it also
states generated Compose files are release output and never edited directly.

`scripts/check-env-policy.js` uses the existing `js-yaml` dependency (same
fallback pattern as `build-deploy-package.js`) to inspect `docker-compose.yml`,
`agent/docker-compose.yml` and `agent/docker-compose.sandbox.yml`. It collects
all `${VAR}`/`$VAR` references in text and checks each is documented (active or
commented assignment) in the matching `.env.example`. It walks service
`environment` entries and rejects literal keys not in an explicit allowlist of
fixed internal/security constants (e.g. `docker-proxy` permission switches,
container `PORT`, service hostnames, fixed container paths, DB role/name).
Values are never printed, only file/service/key and the missing/interpolation
instruction. `verify-local.sh` runs both shell test suites and the policy check.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · Portable Bash CLI shipped in package | No new host dependency beyond existing Bash; works offline on server/agent; easy to inspect and test | More careful quoting/parsing than a language library | chosen |
| B · Node CLI | Reuses repo runtime and easier AST/parser | Deployment package prerequisites are Docker + Bash; hosts may not have Node; package would need Node installed | rejected |
| C · Python script | Good parsing libraries | Python not guaranteed on deployment hosts; different prerequisite | rejected |
| D · `envsubst`/`source` based merge | Simple | Evaluates/sources untrusted env files, loses comments/values, unsafe for secrets/special characters | rejected |
| E · Auto-migrate inside deploy.sh | Zero extra step | Rewrites operator secrets/config without review; surprising during rollout | rejected; warn with explicit commands |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Template or target missing/unreadable | Wrong path or package extraction issue | Exit 2 with path in stderr | `env-migrate.test.sh` missing-file cases; no target change | Restore file/path and rerun |
| Duplicate active key | Manual copy/paste created duplicate | Exit 2 naming key/line numbers, no values | duplicate template/target tests; no write | Remove duplicate then rerun |
| Invalid active line or multiline value | Unsupported dotenv syntax | Exit 2 naming file:line | parser strictness test; no write | Fix line manually |
| Write interrupted/failed | Disk full or permission denied | Temp file in same dir; nonzero exit; trap removes temp | atomic-write failure/cleanup test; target unchanged | Fix disk/permissions and rerun |
| Secret leaked in migration output | Diff lists values | Output masking; sentinel test asserts absence | redaction tests for added/kept/preserved values | Report/fix test; rotate only if exposed elsewhere |
| Operator misses new flag | Forgot to migrate before deploy | `deploy.sh --check` detects exit 1 and prints warning | `deployPackage.test.js` checks warning/no rewrite | Run `./env-migrate.sh --diff` then `--write` |
| New operator flag hardcoded in Compose | Direct edit of generated/source Compose | `check-env-policy.js` fails literal allowlist check | policy fixture test | Move to `.env.example` active key and `${VAR:-default}` interpolation |
| Policy check blocks legitimate constant | New fixed internal constant not allowlisted | Policy reports service/key in CI | Allowlist update reviewed with reason; fixture test | Add explicit allowlist entry with justification |

## Security considerations

- Authentication/authorization: not applicable (local CLI/policy script). No API.
- Input validation: strict line grammar, reject duplicate active keys, symlinks,
  same template/target, and missing files; unsupported active lines fail closed.
- Secrets: env files are never sourced/evaluated/expanded; values are preserved
  raw; all preview/check output masks secret-like keys (`*PASSWORD*`, `*SECRET*`,
  `*TOKEN*`, `*KEY*`, `*PRIVATE*`, `*CREDENTIAL*`) and URL userinfo values;
  errors print path/line/key only. `--write` uses `umask 077`, same-directory
  temp + mode 0600, backup mode 0600; backup filename does not contain secrets.
- Policy checker never prints literal values, only paths/service/key; it fails
  closed when YAML parse or file read fails.
- Deployment flow: no silent mutation of `.env`; operator reviews diff before
  writing; generated Compose remains release output.

## Performance

- Env files are small (hundreds of lines); Bash `read` loop and associative
  arrays are O(n) with no network or external service calls.
- Policy checker parses a handful of small Compose files with js-yaml once.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Bash < 4 lacks associative arrays | Tool fails at startup | Explicit version check with clear error; deployment scripts already use Bash; test syntax |
| Value with quotes/`=`/spaces/`#` changed on merge | Breaks auth/DB config | Preserve raw text after `=`; fixture test covers all cases and nonsecret/hashes |
| Secret in unknown preserved key shown in warning | Secret leak in terminal/log | Mask values based on key pattern; test sentinel |
| New template key added while target has legacy key removed from template | Legacy key dropped from active docs | Preserve under marked section + report; `--write` keeps it; docs explain cleanup |
| Target symlink pointing elsewhere | Writing could overwrite wrong file | Reject symlink, same-file and non-regular files |
| Policy allowlist too broad | New hardcoded operator flag slips through | Per-path/service/key allowlist with reasons; test new literal on `api` fails |
| Compose var referenced in generated package only | Policy source drift | Package generated from source; README explains; deploy check does env drift |

## Review focus

Point the independent reviewer at the risky seams; do not ask it to discover
the whole design.

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Bash parsing/quoting | Values with quotes/`=`/`#`/spaces and duplicate/symlink handling can corrupt `.env` | `bash scripts/env-migrate.test.sh`; inspect `parse`/atomic write sections |
| Secret exposure | Preview/diff/check/deploy output can leak values | sentinel tests assert no secret in stdout/stderr; inspect mask functions and error messages |
| Deployment integration | Package must include executable tool and warn without auto-writing | `cd backend && npx jest --runInBand src/__tests__/deployPackage.test.js`; inspect deploy templates |
| Env-only policy | Over-broad allowlist or false negatives in compose reference extraction | `bash scripts/check-env-policy.test.sh` and `node scripts/check-env-policy.js` |

## Rollout

1. Add script CLI + hermetic tests and policy checker + fixture tests.
2. Wire tool into deployment package build and deploy warnings; update package
   README and top-level README.
3. Wire `verify-local.sh` to run tool/policy tests and policy check; update
   planning indexes; run full local verification and open PR for review.
4. Rollback: revert the commit; no migrations, persisted state or service API
   changes. Existing generated packages keep working with the prior flow.
