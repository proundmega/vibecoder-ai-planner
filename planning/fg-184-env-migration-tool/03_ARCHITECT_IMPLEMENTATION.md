# 03 — Implementation (fg-184)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status
> (`00`). Delete optional sections that do not apply.

## Plan

Ordered slices; each should be independently verifiable.

1. **Migration CLI** — implement `scripts/env-migrate.sh` with strict parser,
   field-preserving merge, masked preview/diff/check, atomic backup write and
   hermetic `scripts/env-migrate.test.sh` — verify: `bash scripts/env-migrate.test.sh`.
2. **Env-only policy** — implement `scripts/check-env-policy.js` with compose
   var documentation + literal allowlist checks and fixture tests — verify:
   `bash scripts/check-env-policy.test.sh`.
3. **Deployment package integration** — ship executable tool copies, add
   `deploy.sh` drift warnings and package/repo README update workflow; extend
   `deployPackage.test.js` — verify:
   `cd backend && npx jest --runInBand src/__tests__/deployPackage.test.js`.
4. **Wiring and evidence** — add scripts checks to `scripts/verify-local.sh`,
   update planning indexes, run full local verification and record results.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `scripts/env-migrate.sh` | CREATE | Shared Bash 4+ env template merge/diff/check/write CLI with secret masking, raw value preservation, preserved extra keys, atomic 0600 write/backup, strict input validation. |
| `scripts/env-migrate.test.sh` | CREATE | FR1/FR2/NFR1 hermetic tests for parsing, preservation, additions, extras, idempotency, outputs/exit codes, masking, permissions/backup and failure cases. |
| `scripts/check-env-policy.js` | CREATE | Production Compose env policy checker: documented variable refs, service literal allowlist, no literal values in findings. |
| `scripts/check-env-policy.test.sh` | CREATE | FR4/NFR2 fixture tests for current repo, missing docs, new literal flag and documented interpolation pass. |
| `scripts/build-deploy-package.js` | MODIFY | Include executable `env-migrate.sh` in generated `server/` and `agent/` package directories. |
| `scripts/deploy-templates/server/deploy.sh` | MODIFY | Recommend migration commands when `.env` lacks template keys before pulling/starting; never rewrite `.env`; fail on tool errors. |
| `scripts/deploy-templates/agent/deploy.sh` | MODIFY | Recommend migration commands when `.env` lacks template keys before pulling/starting; abort on tool errors. |
| `scripts/deploy-templates/README.md` | MODIFY | Document package tool, update migration workflow, and Compose env-only policy / no direct generated Compose edits. |
| `scripts/verify-local.sh` | MODIFY | Run env migration/policy shell tests and repo `check-env-policy.js` in the local verification flow. |
| `README.md` | MODIFY | Document env migration commands for server/agent `.env` updates and that generated Compose is not edited directly. |
| `backend/src/__tests__/deployPackage.test.js` | MODIFY | FR3 assertions for tool copies/modes, deploy warning behavior/no rewrite and package README update flow. |
| `planning/fg-184-env-migration-tool/` | CREATE | Planning suite (00–03). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Add in-review fg-184 index rows. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Script integration | `scripts/env-migrate.test.sh` | FR1 preserves raw values, adds template keys/comments, preserves unknown keys, idempotent and defaults for server/agent | `bash scripts/env-migrate.test.sh` |
| FR2 | Script integration | `scripts/env-migrate.test.sh` | FR2 dry-run, --diff, --check exit codes, masked values, atomic --write/backup/mode, invalid/duplicate/symlink rejection | `bash scripts/env-migrate.test.sh` |
| FR3 | Backend package test | `backend/src/__tests__/deployPackage.test.js` | FR3 generated server/agent packages include executable env-migrate.sh, deploy warnings and README update flow | `cd backend && npx jest --runInBand src/__tests__/deployPackage.test.js` |
| FR4 | Script integration | `scripts/check-env-policy.test.sh` | FR4 repo policy passes and fixtures fail undocumented/literal entries and pass documented interpolation | `bash scripts/check-env-policy.test.sh` |
| NFR1 | Script integration | `scripts/env-migrate.test.sh` | NFR1 sentinel secrets absent from output, mode 0600, no partial write/temp on failure, no eval/source | `bash scripts/env-migrate.test.sh` |
| NFR2 | Backend + scripts regression | `backend/src/__tests__/deployPackage.test.js`, `scripts/check-env-policy.test.sh` | NFR2 existing package/deploy flows, current templates and repo policy remain compatible | `cd backend && npx jest --runInBand src/__tests__/deployPackage.test.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author self-check | None | implementation and local verification completed in `63e97469`; PR #673 opened | initial review pending |
| 1 | independent read-only review (PR #673 at `422833a6`) | Blocking: `mask_value` only masked `user:pass@` URLs, leaking password-only/token-only/raw-slash userinfo forms (NFR1). Non-blocking: policy reference parser missed adjacent bare refs, treated `$${LITERAL}` and inline comments as variables, mislabeled list-form pass-through env entries, used `cp -p` backup mode window, and `verify-local --agent` scripts layer could run policy tests without backend `js-yaml` deps; test gaps for URL forms, post-mktemp cleanup, extra-only no-op, policy fixtures, deploy clean/abort paths. | Fixed in `aab87058`: URL redaction matches any `scheme://...@` userinfo; robust variable scanning (`$$` escape, adjacent/nested refs, YAML-parsed strings to ignore comments); list-form pass-through gets explicit message; backups created mode 0600 from creation via umask/noclobber; scripts layer ensures backend deps; added URL/temp-failure/no-op/policy/deploy tests. | `aab87058`; targeted scripts 92 + 37 and deployPackage 5 passed; full local verification passed; re-review pending |
| 2 | independent read-only review approval (PR #673 at `bdbd1560`) | No blocking findings; merge conflict with current `master` required rebase. Non-blocking notes: strict claims warning on pending evidence cell, Compose-escaped `$${...}` env literal bypassed interpolation check, mapping-form pass-through message accuracy, and Jenkins CI not running the new tool/policy tests. | Rebased onto `master` (`b64d5507`); changed evidence cell to plain `pending` (fg-184 strict warning cleared); policy scanner handles `$$$VAR`, treats `$${...}` as a literal hardcoded value, and distinguishes mapping/list pass-through; added Jenkins `Scripts Policy` stage; expanded fixtures to 49 policy tests. | `facb7c4f`; re-review/merge pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-31 | `63e97469` | `bash scripts/verify-local.sh --quick` passed: backend 316 suites / 4156 tests, backend lint 0 errors (39 warnings), frontend 105 files / 988 tests + typecheck/lint/build, contract 49 tests, env migration tool 72 tests, compose env policy 23 tests + repo policy clean, planning/template/claims checks passed, agent gate tests 30 passed; `git diff --check` clean | PR #673 opened for review |
| 2026-12-31 | `aab87058` | Review fix: `bash scripts/verify-local.sh --quick` passed (backend 316 suites / 4156 tests, frontend 105 files / 988 tests, contract 49, env migration 92 tests, env policy 37 tests + repo clean, planning checks, agent gate 30); `node planning/verify-matrix.js --suite fg-184` 6/6 passed; deployPackage.test.js 5/5; `git diff --check` clean | PR #673 review findings resolved; re-review pending |
| 2026-12-31 | `facb7c4f` | Rebased onto `master` after #664/#665; `bash scripts/verify-local.sh --quick` passed (backend 322 suites / 4211 tests, frontend 107 files / 996 tests, contract 49, env migration 92 tests, env policy 49 tests + repo clean, planning checks, agent gate 30, eval gate 55); Jenkins `Scripts Policy` stage added; `git diff --check` clean | PR #673 review notes addressed; ready for merge |
