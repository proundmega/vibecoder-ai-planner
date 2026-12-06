# 03 — Implementation (fg-109)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Add the regenerator** — fixed `package-lock.json` command, path
   confinement, deletion and failure results — verify:
   `LockfileRegeneratorTest`.
2. **Wire the fix lifecycle** — regenerate after the model and before
   verification; fail closed on a non-zero result — verify:
   `FixWorkerTest`.
3. **Expose the original conflict set** — keep the base-merge paths after the
   model edits or stages the worktree — verify: `WorkspaceManagerTest`.
4. **Run the full agent suite** — no regression in the no-conflict path.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/LockfileRegenerator.java` | CREATE | plan/delete/regenerate `package-lock.json` with a fixed npm command |
| `agent/src/main/java/com/vibecode/agent/harness/FixWorker.java` | MODIFY | regenerate after the model, before verification; fail closed |
| `agent/src/main/java/com/vibecode/agent/service/WorkspaceManager.java` | MODIFY | expose the original base-merge conflict paths |
| `agent/src/test/java/com/vibecode/agent/harness/LockfileRegeneratorTest.java` | CREATE | planning, deletion, quoting, escapes, symlink and managed-set coverage |
| `agent/src/test/java/com/vibecode/agent/harness/FixWorkerTest.java` | MODIFY | regeneration ordering, unsupported lockfile and failure coverage |
| `agent/src/test/java/com/vibecode/agent/service/WorkspaceManagerTest.java` | MODIFY | conflict set survives model edits and clears after publish |
| `planning/fg-109-lockfile-regeneration/*` | CREATE | This suite (moved to `DONE/` on closeout) |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D8 points at fg-109 |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite |
| `planning/THREE_WORKER_PLANS.md` | MODIFY | Record the requested overage |

No backend, API, generated-client, DB, frontend or auth change.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `LockfileRegeneratorTest`, `FixWorkerTest` | `deletesTheConflictedLockfileBeforeRunningTheCommand`; `regeneratesAConflictedPackageLockBeforeVerification` | `cd agent && mvn -q -Dtest=LockfileRegeneratorTest,FixWorkerTest test` |
| FR2 | Agent unit | `LockfileRegeneratorTest`, `FixWorkerTest` | `ignoresUnsupportedLockfilesManifestsAndEscapes`; `quotesAPackageDirectoryWithSpaces`; `refusesASymlinkedLockfile`; `refusesASymlinkedParentAndLeavesTheOutsideFileAlone`; `refusesASymlinkedParentThatStaysInsideTheWorkspace`; `refusesADirectoryTarget`; `leavesAnUnsupportedLockfileToTheModel` | `cd agent && mvn -q -Dtest=LockfileRegeneratorTest,FixWorkerTest test` |
| FR3 | Agent unit | `FixWorkerTest` | `failsTheRunWhenLockfileRegenerationFails` | `cd agent && mvn -q -Dtest=FixWorkerTest test` |
| NFR1 | Agent unit | `FixWorkerTest`, `WorkspaceManagerTest` | `publishesAFixThroughTheProductionAdapters`; `mergeBaseForConflictsLeavesTheMergeForTheFixer`; `mergePublishIsARealMergeCommitAndGuardsOnlyTheFix` | `cd agent && mvn -q -Dtest=FixWorkerTest,WorkspaceManagerTest test` |

## Verification commands

```bash
cd agent && mvn -q -Dtest=LockfileRegeneratorTest,FixWorkerTest,WorkspaceManagerTest test
cd agent && mvn -q test
```

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `c043214c` | Agent full 1332 (10 skipped); targeted LockfileRegenerator 8, FixWorker 49, WorkspaceManager 137; 0 failures; Jenkins PR-444 #1 SUCCESS (content head `98527015`) | FR1–FR3/NFR1 pass: a conflicted `package-lock.json` is deleted and regenerated before verification, unsupported lockfiles stay model-owned, path escapes/symlinks are refused, and a failed regeneration aborts before publish. No backend/API/DB/frontend/auth change. |
| 2026-12-06 | `b246079c` | Jenkins PR-444 #2 SUCCESS (reviewed head); agent full 1332 (10 skipped); targeted 194; 0 failures | Reviewed head before the parent-symlink fix. |
| 2026-12-06 | `79e14277` | Agent full 1335 (10 skipped); targeted 197; 0 failures | Review fix: resolve the workspace and lockfile parent with `toRealPath()`, reuse `WorkspacePathPolicy.resolveWritable`, refuse a symlinked parent or directory target, keep the original conflict set through staging, treat a backslash as a literal filename character, and assert no post-fix install/verification after a regeneration failure. |
| 2026-12-06 | `d0baa2ee` | Jenkins PR-444 #4 SUCCESS (final head); agent full 1335 (10 skipped); targeted 197; 0 failures | Final review-fix head after the parent-symlink, staging, directory-target and evidence updates. |
| 2026-12-06 | merged `351aa510` | Jenkins PR-444 #5 SUCCESS (final head `d1b6f868`); agent full 1335 (10 skipped); targeted 197; 0 failures | Merged as #444; closes `fg-36` D8 for npm. fg-109 D1 (other package managers), D2 (skip the model for lockfile-only conflicts) and D3 (plan/delete TOCTOU) remain deferred. |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the fixed command, path confinement and fail-closed ordering. | — | — |
| 1 | independent reviewer | A symlinked parent escaped the workspace because only the final component was checked; the “stable after staging” claim, the directory-target branch, final-head evidence and overage acceptance were incomplete. | Resolve the workspace and parent with `toRealPath()` and reuse the write-path policy before deleting; refuse a symlinked parent or directory target; add the outside-parent, inside-alias, directory, staging and backslash regressions; assert no post-fix commands after a regeneration failure; add the reviewed-head row and this round. | fixed at `79e14277`; final head `d1b6f868`; full agent 1335/10, targeted 197; Jenkins PR-444 #4 and #5 SUCCESS |
