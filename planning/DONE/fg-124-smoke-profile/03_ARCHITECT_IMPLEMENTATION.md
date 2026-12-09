# 03 — Implementation (fg-124)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Fetch the profile** — add a `RepoProfileSource` to the processor,
   defaulting to `RepoProfileFetcher`, and fetch before the deadline — verify:
   processor test.
2. **Apply the sandbox** — use `withRepoProfile` with the workspace/cache paths
   and create the effective spec — verify: processor test.
3. **Fail closed** — invalid, mismatched and mTLS cases fail before clone — verify:
   processor tests.
4. **Link the deferred item** — point fg-115 D3 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/MergeSmokeProcessor.java` | MODIFY | `RepoProfileSource`, pre-deadline fetch, repo binding check, effective profile sandbox, invalid/mismatch/mTLS refusal. |
| `agent/src/test/java/com/vibecode/agent/harness/MergeSmokeProcessorTest.java` | MODIFY | Profile applied with the real cache path, repo mismatch/SSH match, invalid, mTLS, transient-failure and missing-profile tests. |
| `planning/DONE/fg-115-post-merge-smoke-command/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-124. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-124-smoke-profile/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `MergeSmokeProcessorTest.java` | profile applied through `withRepoProfile(profile, projectId, version, repoDir, cacheDir)` and the profile spec is created | `cd agent && mvn -q -Dtest=MergeSmokeProcessorTest test` |
| FR2 | Agent unit | `MergeSmokeProcessorTest.java` | invalid, mismatched and mTLS profiles fail before clone; a transient fetch failure or missing profile keeps the default sandbox and the command still passes | same |
| NFR1 | Existing suites | `agent && mvn -q test` | smoke, sandbox, host-mode and no-publish paths unchanged; no generated API diff | `cd agent && mvn -q test` |

Name tests with the requirement ID (`FG-124 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the pre-deadline fetch, the effective config and the fail-closed paths. | — | — |
| 1 | reviewer | The smoke path applied the active profile without checking `profile.repo_url` against the clone target, so a project reconnected after activation could run with a stale profile; FR2's transient-fetch fallback was untested. | Added the normalized repo binding check before clone (mirroring the build/fix paths), mismatch/SSH-form/transient/missing-profile tests, the real cache path in FR1, and merged master `b4331c98`. | approved; final head `400bda84` (Jenkins #5); merged `d90e999f` |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-08 | `852ca518` | Agent 1360 tests (10 skipped); backend 2978; lint 0 errors | Fetches the active profile before the deadline, applies image/env/caches/services, and fails closed for invalid/mTLS profiles. |
| 2026-12-09 | `f6f5fecb` | Agent 1364 (10 skipped); targeted 18; backend 2978; lint 0 errors | Review round 1: binds the profile to the cloned repository before clone, adds the transient-fetch, missing-profile and SSH/HTTPS match tests, uses the real cache path in FR1, and merges master `b4331c98`. |
| 2026-12-09 | `400bda84` (final docs head; Jenkins #5) | Agent 1364 (10 skipped); targeted 18; backend 2978; lint 0 errors | Final docs head (status-evidence reference); Jenkins PR-481 #5 SUCCESS. |
| 2026-12-09 | merged `d90e999f` | Agent 1364 (10 skipped); targeted 18; backend 2978; lint 0 errors | Merged as #481; closes fg-115 D3. fg-124 D1 (profile setup), D2 (mTLS) and D3 (UI) remain deferred. |
