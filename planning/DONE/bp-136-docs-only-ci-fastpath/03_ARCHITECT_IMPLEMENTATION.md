# 03 — Implementation (bp-136)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Classify changes** — a shell classifier reads the PR's changed paths and
   returns `docs` only for the allowlist; empty/unknown/code/mixed lists return
   `full` — verify: `backend/src/__tests__/ciDocsOnly.test.js`.
2. **Fast-path stages** — `Classify Changes` sets `DOCS_ONLY`; `Planning
   Check` runs for every build; `Docs Check` runs the PR-base whitespace check;
   Setup/Checks/Cypress/Sandbox/Integration/Fleet stages are guarded by
   `DOCS_ONLY != true` — verify:
   `agent/src/test/java/com/vibecode/agent/harness/JenkinsfileCiCleanupTest.java`.
3. **Policy** — document the allowlist and fail-closed behavior in `AGENTS.md`
   — verify: review + planning check.
4. **Evidence** — full Jenkins build on this PR; a docs-only smoke PR after
   merge should finish without the heavy stages.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `scripts/ci-docs-only.sh` | CREATE | Allowlist classifier (`docs` / `full`), fail closed. |
| `Jenkinsfile` | MODIFY | `Classify Changes`, always-on `Planning Check`, `Docs Check` PR-base whitespace, `--no-renames`, `when` guards for heavy stages. |
| `backend/src/__tests__/ciDocsOnly.test.js` | CREATE | Classifier cases: docs, code, CI, scripts, test-asserted docs, mixed, empty (5). |
| `agent/src/test/java/com/vibecode/agent/harness/JenkinsfileCiCleanupTest.java` | MODIFY | Assert the fast-path stages and checks are wired. |
| `AGENTS.md`, `README.md` | MODIFY | CI policy: docs-only fast path; full pipeline for code/config/CI and test-asserted docs. |
| `planning/bp-136-docs-only-ci-fastpath/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements, assumptions and status (#359). |
| `planning/bp-136-docs-only-ci-fastpath/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and results (#359). |
| `planning/DONE/bp-136-docs-only-ci-fastpath/00_ARCHITECT_CHECKLIST.md` | MOVE | Closeout move (#360). |
| `planning/DONE/bp-136-docs-only-ci-fastpath/03_ARCHITECT_IMPLEMENTATION.md` | MOVE | Closeout move (#360). |
| `PENDING.txt` | MODIFY | Index bp-136. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Shell/Jest | `backend/src/__tests__/ciDocsOnly.test.js` | planning/docs list -> `docs`; code/CI/script/mixed and test-asserted docs -> `full` | `cd backend && npx jest src/__tests__/ciDocsOnly.test.js` |
| FR2 | Jenkinsfile | `agent/src/test/java/com/vibecode/agent/harness/JenkinsfileCiCleanupTest.java` | always-on `Planning Check`; `Docs Check` whitespace; heavy stages guarded by `DOCS_ONLY` | `cd agent && mvn -Dtest=JenkinsfileCiCleanupTest test` |
| NFR1 | Shell/Jest + Java | `ciDocsOnly.test.js`, `JenkinsfileCiCleanupTest.java` | empty/unknown/test-asserted docs/code/mixed -> full; Jenkins catch on base failure sets full | same |
| NFR2 | Jenkins | this PR | full pipeline runs on a code/CI change; docs-only smoke after merge | Jenkins PR build |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/ciDocsOnly.test.js
cd agent && mvn -Dtest=JenkinsfileCiCleanupTest test
git diff --check
# CI Docs Check command: git diff --check "origin/${CHANGE_TARGET}" HEAD
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 1 | independent reviewer | The allowlist included `README.md` and the fg-35/bp-135 runbooks, which existing unit tests read; a docs-only PR could skip those tests. | Excluded the three test-asserted docs; added classifier cases; changed `Docs Check` to diff against the PR base; `--no-renames`; added an always-on `Planning Check`; updated README/AGENTS. | passed at `d505c27f`; merged `691cf788` (#359) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | #359 first head | Classifier Jest 4/4; `JenkinsfileCiCleanupTest` 13/13; planning check 14 | Classifier + Jenkinsfile wiring added; full Jenkins build #1 green. |
| 2026-12-03 | review fix `d505c27f` (merged `691cf788`) | Classifier Jest 5/5; `JenkinsfileCiCleanupTest` 13/13; planning check 14 | Excluded test-asserted docs, added `--no-renames`, diff-based whitespace check and the always-on planning check; PR #359 build #2 SUCCESS. |
| 2026-12-03 | bp-136 closeout (PR #360) | Docs only; `node planning/check-planning.js`; `git diff --check` | Docs-only fast path verified: PR #360 build #1 SUCCESS in 22s; only Planning/Docs checks ran; heavy stages skipped; suite moved to DONE. |
