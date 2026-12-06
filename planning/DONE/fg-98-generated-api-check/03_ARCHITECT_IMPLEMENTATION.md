# 03 — Implementation (fg-98)

## Plan

1. Add `scripts/check-generated-api.sh`: regenerate spec/client, then fail on
   any `git status` entry in the configured paths.
2. Wire it into `scripts/verify-local.sh` and a Jenkins `Generated API` stage.
3. Test clean, modified, untracked, unrelated-file and entry-point cases.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `scripts/check-generated-api.sh` | CREATE | Regenerate and drift check. |
| `scripts/verify-local.sh` | MODIFY | Run the check after the API contract test. |
| `Jenkinsfile` | MODIFY | `Generated API` stage in the parallel checks. |
| `backend/src/__tests__/generatedApiArtifacts.test.js` | CREATE | FR1/FR2/NFR1 coverage. |
| `planning/fg-98-generated-api-check/*` | CREATE | This suite. |

Lane size: **4 code files / 171 changed lines**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Node + shell | `generatedApiArtifacts.test.js` | clean passes; modified/untracked fail | `cd backend && npx jest src/__tests__/generatedApiArtifacts.test.js --runInBand` |
| FR2 | Repo wiring | same | verify-local and Jenkinsfile reference the script | same |
| NFR1 | Node + shell | same | unrelated files are ignored | same |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the clean/modified/untracked cases and the real-repo failure path. | — | — |
| 1 | independent reviewer | No blocking. The stage shared the workspace with readers of the files codegen rewrites; `git status` could hide untracked files under a user config; an empty path override degraded to the whole repo; the wiring test was presence-only. | Moved the stage to a sequential slot after Setup; added `-uall` and an empty-path guard; strengthened the wiring assertions and added hidden-untracked and empty-path tests. | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-05 | `f21ba48a` | Backend 201 suites / 2854 tests (check 5); frontend 72/692; lint 0 errors | The check regenerates both artifacts and fails on tracked or untracked drift; verify-local and Jenkins run it. |
| 2026-12-05 | `5396838c` | Backend 201/2856 (check 7); lint 0 errors | Review follow-up: sequential Jenkins stage, hidden-untracked and empty-path coverage, stronger wiring assertions. |
| 2026-12-05 | `515bd75d` | Jenkins PR-414; backend 201/2856 at the merge; frontend 72/693; lint 0 errors | Merged as #414 (head `e2bc5535`); closes `fg-92` D1. D1 (path-scoped runs) remains open. |
