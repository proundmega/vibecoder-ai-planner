---
id: "fg-109"
title: "Deterministic npm Lockfile Regeneration"
status: done
priority: "P2"
effort: "Small"
scope: "Agent"
template: light
risk: "low"
created: "2026-12-06"
updated: "2026-12-06"
pr: 444
branch: "feat/fg-36d8-lockfile-regen"
depends_on: ["fg-36"]
---

# 00 — Deterministic npm Lockfile Regeneration (fg-109)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

`fg-36` D8: when the fixer's base merge conflicts on a lockfile, the model is
told to regenerate it with the package manager, but the supervisor does not do
it itself. A model can hand-edit the lockfile or leave it stale, and the
supervisor would still publish it. This slice makes the npm lockfile path
deterministic: after the model session, the supervisor deletes the conflicted
`package-lock.json` and regenerates it from the merged manifest before
verification.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | When the base merge reports a conflicted `package-lock.json`, the supervisor deletes that file after the model session and runs `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` in its package directory before verification. | `FixWorkerTest.regeneratesAConflictedPackageLockBeforeVerification` asserts the regeneration command runs before the post-fix install and verification; `LockfileRegeneratorTest` asserts the file is deleted before the command. |
| FR2 | Only an exact `package-lock.json` basename is managed; other lockfiles, manifests and files stay model-owned and are never deleted. Paths must remain inside the workspace, and a symlink or directory target is refused. | `LockfileRegeneratorTest` covers unsupported basenames, absolute paths, `..` escapes, deduplication, nested package directories, symlinks and `isManaged`, including `refusesASymlinkedParentAndLeavesTheOutsideFileAlone`, `refusesASymlinkedParentThatStaysInsideTheWorkspace` and `refusesADirectoryTarget`. `FixWorkerTest.leavesAnUnsupportedLockfileToTheModel` asserts no regeneration command for `yarn.lock`. |
| FR3 | A failed regeneration command fails the fix run before verification or publishing with a `lockfile_regeneration_failed` reason. | `FixWorkerTest.failsTheRunWhenLockfileRegenerationFails` asserts `fix/fail`, no `commitStaged` and the reason. |
| NFR1 | The existing no-conflict path, fix queue/lease lifecycle, prompt, verification and publishing behavior are unchanged. | The existing agent suites pass; the new code only runs when `conflictPaths()` contains a managed lockfile. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `npm` is available in the fix sandbox (the Node sandbox image includes it). | Regeneration fails closed and the run is retried/escalated. | The failure path returns `lockfile_regeneration_failed`; the Node image ships npm. |
| A2 | The merged `package.json` is the source of truth for the lockfile. | Regeneration could resolve a different dependency set. | The file is derived data; the prompt already tells the model to regenerate from the manifest. |
| A3 | Deleting the conflicted lockfile removes its markers and lets npm write a clean file from the merged manifest. | npm would still see conflict markers and fail closed. | `LockfileRegeneratorTest` asserts the deletion precedes the command; the command is the existing npm lockfile-only install. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Agent lockfile generation | new fixed-command regenerator for `package-lock.json` | `LockfileRegenerator.java` |
| Fix lifecycle | regeneration runs after the model and before verification; failure aborts the run | `FixWorker.java` |
| Workspace | expose the original base-merge conflict set to the regenerator | `WorkspaceManager.conflictPaths()` |
| Backend/API/DB/frontend/auth | none | readiness gate |
| Rollback plan | revert the additive class and the `FixWorker` call | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration, frontend or backend change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #444, merged `351aa510` | ☑ |
| Implementation completed | `c043214c` (regenerator, `FixWorker` wiring and tests); review fix `79e14277` (symlink-parent refusal); merge heads `98527015`, `ee3f3579`, `351aa510` | ☑ |
| Verification results | `03` → Results (agent full 1335, 10 skipped; targeted LockfileRegenerator 11, FixWorker 49, WorkspaceManager 137 = 197; 0 failures); Jenkins PR-444 #1 (`98527015`), #2/#3 (`b246079c`), #4 (`d0baa2ee`) and #5 (`d1b6f868`) SUCCESS; merged as `351aa510` | ☑ |
| Suite closed | #444, merged `351aa510`; `fg-36` D8 closed for npm; D1/D2/D3 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Deterministic regeneration for other package managers (yarn/pnpm/bun, Cargo/Go/Python/PHP/Ruby and `npm-shrinkwrap.json`) | fg-36 D8 | Agent | follow-up; unknown lockfiles stay with the model | open |
| D2 | Skip the model turn entirely for a lockfile-only conflict and just regenerate/verify | fg-36 D8 | Agent | follow-up; the current slice keeps the fix lifecycle unchanged | open |
| D3 | Close the plan/delete TOCTOU by deleting through a secure directory handle (`SecureDirectoryStream`) or `WorkspaceSecureFile` instead of re-resolving the path | fg-109 review | Agent | follow-up; the direct symlink-parent escape is closed, but a sandbox process could swap the parent between plan and delete | open |

## Decisions needed from the user

*None. Unsupported lockfiles stay model-owned; npm is the repository's default
toolchain and is present in the sandbox image.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
