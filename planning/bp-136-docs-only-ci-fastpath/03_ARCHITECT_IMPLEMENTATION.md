# 03 — Implementation (bp-136)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Classify changes** — a shell classifier reads the PR's changed paths and
   returns `docs` only for the allowlist; empty/unknown/code/mixed lists return
   `full` — verify: `backend/src/__tests__/ciDocsOnly.test.js`.
2. **Fast-path stages** — `Classify Changes` sets `DOCS_ONLY`; `Docs Check`
   runs the planning and whitespace checks; Setup/Checks/Cypress/Sandbox/
   Integration/Fleet stages are guarded by `DOCS_ONLY != true` — verify:
   `agent/src/test/java/com/vibecode/agent/harness/JenkinsfileCiCleanupTest.java`.
3. **Policy** — document the allowlist and fail-closed behavior in `AGENTS.md`
   — verify: review + planning check.
4. **Evidence** — full Jenkins build on this PR; a docs-only smoke PR after
   merge should finish without the heavy stages.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `scripts/ci-docs-only.sh` | CREATE | Allowlist classifier (`docs` / `full`), fail closed. |
| `Jenkinsfile` | MODIFY | `Classify Changes`, `Docs Check`, `when` guards for heavy stages. |
| `backend/src/__tests__/ciDocsOnly.test.js` | CREATE | Classifier cases: docs, code, CI, scripts, mixed, empty. |
| `agent/src/test/java/com/vibecode/agent/harness/JenkinsfileCiCleanupTest.java` | MODIFY | Assert the fast-path stages and checks are wired. |
| `AGENTS.md` | MODIFY | CI policy: docs-only fast path; full pipeline for code/config/CI. |
| `planning/bp-136-docs-only-ci-fastpath/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements, assumptions and status. |
| `planning/bp-136-docs-only-ci-fastpath/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and results. |
| `PENDING.txt` | MODIFY | Index bp-136. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Shell/Jest | `backend/src/__tests__/ciDocsOnly.test.js` | planning/docs list -> `docs`; code/CI/script/mixed -> `full` | `cd backend && npx jest src/__tests__/ciDocsOnly.test.js` |
| FR2 | Jenkinsfile | `agent/src/test/java/com/vibecode/agent/harness/JenkinsfileCiCleanupTest.java` | `Classify Changes`/`Docs Check`; heavy stages guarded by `DOCS_ONLY` | `cd agent && mvn -Dtest=JenkinsfileCiCleanupTest test` |
| NFR1 | Shell/Jest | `ciDocsOnly.test.js` | empty, unknown root, planning script, mixed and code lists fail closed | same |
| NFR2 | Jenkins | this PR | full pipeline runs on a code/CI change; docs-only smoke after merge | Jenkins PR build |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/ciDocsOnly.test.js
cd agent && mvn -Dtest=JenkinsfileCiCleanupTest test
git diff --check
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | pending | pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-02 | #359 | Classifier Jest 4/4; `JenkinsfileCiCleanupTest` 13/13; planning check 14 | Classifier + Jenkinsfile wiring added; full Jenkins build on this PR; docs-only smoke after merge. |
