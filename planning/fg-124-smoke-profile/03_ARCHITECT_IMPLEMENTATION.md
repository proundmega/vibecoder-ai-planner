# 03 — Implementation (fg-124)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Fetch the profile** — add a `RepoProfileSource` to the processor,
   defaulting to `RepoProfileFetcher`, and fetch before the deadline — verify:
   processor test.
2. **Apply the sandbox** — use `withRepoProfile` with the workspace/cache paths
   and create the effective spec — verify: processor test.
3. **Fail closed** — invalid profile and mTLS cases fail before clone — verify:
   processor tests.
4. **Link the deferred item** — point fg-115 D3 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/MergeSmokeProcessor.java` | MODIFY | `RepoProfileSource`, pre-deadline fetch, effective profile sandbox, invalid/mTLS refusal. |
| `agent/src/test/java/com/vibecode/agent/harness/MergeSmokeProcessorTest.java` | MODIFY | Profile applied, invalid profile and mTLS tests. |
| `planning/DONE/fg-115-post-merge-smoke-command/00_ARCHITECT_CHECKLIST.md` | MODIFY | D3 points at fg-124. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review`, then `Merged`. |
| `planning/fg-124-smoke-profile/*` | CREATE | This suite (moved to `DONE/` on closeout). |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `MergeSmokeProcessorTest.java` | profile applied through `withRepoProfile` and the profile spec is created | `cd agent && mvn -q -Dtest=MergeSmokeProcessorTest test` |
| FR2 | Agent unit | `MergeSmokeProcessorTest.java` | invalid profile and mTLS fail before clone; default path still runs | same |
| NFR1 | Existing suites | `agent && mvn -q test` | smoke, sandbox, host-mode and no-publish paths unchanged; no generated API diff | `cd agent && mvn -q test` |

Name tests with the requirement ID (`FG-124 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the pre-deadline fetch, the effective config and the fail-closed paths. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-08 | `852ca518` | Agent 1360 tests (10 skipped); backend 2978; lint 0 errors | Fetches the active profile before the deadline, applies image/env/caches/services, and fails closed for invalid/mTLS profiles. |
