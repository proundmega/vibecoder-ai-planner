# 01 — Requirement (fg-184)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

Release packages regenerate `server/docker-compose.yml` and
`agent/docker-compose.yml` from the repository Compose files and ship new
`.env.example` templates. A server or agent host keeps its old `.env` across
releases, so new active template flags are not added automatically. Operators
currently compare/copy those flags by hand, which is error-prone and can lose
local values or paste secrets incorrectly. Editing the generated Compose file
works until the next release overwrites it, so the deployment contract needs an
easy env migration path and a check that new configurable flags are env-backed.

## Goals

1. Provide one portable tool for server and agent `.env` files that previews a
   merge/diff against the new `.env.example`, preserves existing values and
   unknown keys, adds missing template keys, masks secrets, and writes safely.
2. Ship the tool in generated deployment packages and make `deploy.sh` warn when
   `.env` is behind the template without silently rewriting it.
3. Enforce env-only configuration for production Compose files through a
   repeatable policy check and document the update workflow.

## Non-goals

- A cloud configuration service, GUI, or automatic remote deployment.
- Automatically deleting deprecated operator keys or rewriting values.
- Changing application flags, defaults, image pinning or release metadata.
- Migrating local `.env` files inside the repository checkout automatically.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Deployment hosts have Bash 4+ and standard coreutils, as already required by `deploy.sh` and `host-init.sh`. | A per-host Node/Python dependency would be needed or the tool would not run. | Bash syntax + hermetic tests run on the repo's Bash; deployment README states the existing shell prerequisite. | open |
| A2 | Active `KEY=value` lines in `.env.example` are the canonical flags; commented examples are optional documentation until activated in the template. | Optional flags could need copying before activation, or commented samples could silently become active. | Merge tests keep target-only keys and add only active template keys; current templates are parsed in tests. | open |
| A3 | Existing literal Compose environment entries are fixed container/internal/security constants; every operator-configurable flag is interpolated from `.env`. | The policy check could block a legitimate fixed constant until the allowlist is updated, or miss configurable literals. | `scripts/check-env-policy.test.sh` covers current repo and synthetic literal/interpolated fixtures. | open |
| A4 | Keeping unknown target keys in a marked preserved section is safer than dropping them. | Output can retain obsolete keys, requiring a documented manual cleanup step. | Merge test asserts unknown keys survive and are reported. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `scripts/env-migrate.sh` merges an env template into an existing env file: it keeps every existing active value byte-for-byte, adds missing active template keys in template order with template comments preserved, preserves unknown target keys in a marked section, and is idempotent. It accepts `--template`/`--target` (defaults `.env.example`/`.env`) for server and agent profiles. | Shell tests cover existing value preservation (including quoted/`=`/space/comment-containing values), added template keys/comments, preserved unknown keys, idempotent second run and server/agent default paths. |
| FR2 | The tool previews by default without writes, lists added/preserved/kept statuses, masks secret-like values in all output, supports `--diff` detail, `--check` (exit 0 clean / 1 missing keys / 2 errors), and `--write` with atomic replacement, mode 0600 and timestamped backup (`--no-backup` opt-out). It fails closed on missing files, duplicate active keys, same template/target, symlinks and unsupported active lines without evaluating/sourcing values. | Shell tests assert dry-run leaves target unchanged, diff/check behavior and exit codes, secret sentinel never appears in output, write preserves values/adds keys, mode 0600, backup creation and atomic failure cleanup, and rejection of duplicate/symlink/invalid inputs. |
| FR3 | Generated deployment packages include executable `server/env-migrate.sh` and `agent/env-migrate.sh`; `server/deploy.sh` and `agent/deploy.sh` check `.env` against `.env.example` and warn with the diff/write commands when keys are missing without modifying `.env`; package and repo docs describe keeping `.env`/`agent.ini` across updates and migrating before deploy. | `deployPackage.test.js` builds a package and asserts both tool copies/modes, warning behavior in both deploy scripts, and README instructions; repo README documents commands. |
| FR4 | `scripts/check-env-policy.js` parses production Compose files, verifies every referenced `${VAR}` is documented in the matching env example, and rejects new hardcoded environment literals unless explicitly allowlisted as fixed internal/security constants. `scripts/verify-local.sh` runs the tool/policy tests and policy check; docs state generated Compose files are not edited directly and new flags go through `.env.example`/interpolation. | `scripts/check-env-policy.test.sh` covers current repo pass and fixture failures for undocumented vars, new literal env entries, and passes for interpolated+documented entries; policy script exits nonzero on violations without printing literal values. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | The migration tool never evaluates or sources env files, never prints secret values (including backup paths/content), writes only explicit `--write` output as mode 0600 via same-directory atomic rename, creates backups mode 0600, and handles malformed/duplicate input with exit 2 and no partial target change. | Shell tests assert sentinel secrets absent from stdout/stderr, no temp/partial files after failure, backup/target permissions, and duplicate/missing/symlink rejection. |
| NFR2 | Backward compatibility: existing `.env.example` files, package layout/build behavior, Compose services/images, deploy scripts' normal deployment flow and existing tests remain valid; the policy check passes the current repository with existing fixed constants allowlisted, and the migration tool handles the current server/agent templates. | Full backend/frontend tests, shell tests, `node scripts/check-env-policy.js` on the repo, `deployPackage.test.js`, planning/template/claims checks and `git diff --check` pass. |

## In scope

- Shared Bash env migration CLI with hermetic tests.
- Compose env-only policy checker with fixture tests and repo wiring.
- Deployment package generation, deploy.sh drift warnings, package README and
  top-level env documentation.
- Planning suite/index updates and local verification wiring.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None. | no backend API change |
| Database/migrations | None. | no migration |
| Frontend | None. | no frontend change |
| Agent/harness | Deployment agent package gains `agent/env-migrate.sh` and deploy warning; Java agent runtime behavior unchanged. | `scripts/build-deploy-package.js`, `scripts/deploy-templates/agent/deploy.sh` |
| Permissions/auth | None. | no auth change |
| Background jobs/external calls | None; tool is local/offline and reads only env text files. | `scripts/env-migrate.sh` |
| Downstream tickets | Documented update flow complements existing deployment package generation. | `scripts/deploy-templates/README.md`, `README.md` |
| Rollback | Revert scripts/template/docs/tests commit; no migrations or persisted state. | git revert |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Automatic rewrite in `deploy.sh` and interactive merge/prune UI — see `00`
  D1/D2.
- Additional frontend/backend env profile wrappers — see `00` D3.

## Dependencies

- Depends on: existing deployment package generator and env templates (fg-141,
  fg-148, fg-54).
- Blocks: none.
