---
id: "bp-136"
title: "Docs-Only CI Fast Path"
status: done
priority: "P1"
effort: "Small"
scope: "Infra"
created: "2026-12-02"
updated: "2026-12-03"
pr: 359
branch: "ci/bp-136-docs-only-fastpath"
depends_on: ["bp-135"]
---

# 00 — Docs-Only CI Fast Path (bp-136)

> Lightweight suite: a CI-only change with no API/DB contract, auth/permission,
> migration or agent-boundary change.

## Why this ticket exists

The Jenkins controller runs the full pipeline for every PR build. Planning and
closeout PRs change only Markdown/index files, but still spend ~13.5 minutes on
backend/frontend/agent/Cypress/Docker stages. On the current headless laptop
(i5-12500H, 20 GiB) that is the build bottleneck. This ticket adds a bounded
docs-only fast path: planning/docs-only PRs run the planning check and a
whitespace check, while any code, config, CI, script, test or mixed change
continues to run the full pipeline.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Classify a PR as docs-only only when every changed path is in the docs/planning allowlist. | `scripts/ci-docs-only.sh` returns `docs` for `planning/**/*.md`, `PENDING.txt`, `FUTURE_IDEAS.txt`, `DREAM*.md`, `AGENTS.md`, `architecture/**/*.md`, `ai/**/*.md` and the other root docs the script allows; code/script/CI paths and docs asserted by tests return `full`. |
| FR2 | A docs-only PR runs the planning and whitespace checks and skips heavy stages. | Jenkins runs the always-on planning check and a PR whitespace check; Setup/Checks/Cypress/Sandbox/Integration/Fleet are skipped. |
| NFR1 | Classification fails closed to the full pipeline. | An empty/unknown change list, a code/config/CI/script/test path, a test-asserted doc, a mixed list, or an unresolved PR base runs the full pipeline. |
| NFR2 | Code/config/CI changes keep the full pipeline. | The existing full stages and their cleanup remain unchanged for non-doc changes. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The Jenkins GitHub PR build exposes `CHANGE_ID`/`CHANGE_TARGET` and a target ref. | The classifier falls back to the full pipeline. | Jenkinsfile `Classify Changes`; classification failure is logged and `DOCS_ONLY=false`. |
| A2 | The planning suite and root/index docs are the only files a closeout touches. | A closeout with code changes runs the full pipeline (safe). | Real docs-only PRs after rollout. |
| A3 | The docs-only allowlist excludes documents asserted by existing tests. | A docs-only PR could skip a doc-contract test and merge green. | `README.md` and the fg-35/bp-135 runbooks are excluded; their PRs run the full pipeline. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, auth, permissions, agent | n/a — CI only | readiness gate |
| Jenkins | classify changes; docs-only check stage; `when` guards | `Jenkinsfile`, `scripts/ci-docs-only.sh` |
| Tests | classifier unit test; Jenkinsfile wiring test | `backend/src/__tests__/ciDocsOnly.test.js`, `agent/.../JenkinsfileCiCleanupTest.java` |
| Policy | `AGENTS.md`, `README.md` CI sections | #359 |

## Readiness gate (before implementation)

- [x] Scope is CI-only and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #359, merged `691cf788` | ☑ |
| Implementation completed | #359; reviewed at `d505c27f` | ☑ |
| Verification results | `03` Results: classifier 5/5; Jenkinsfile 13/13; planning 14; PR #359 build #2 SUCCESS; PR #360 build #1 SUCCESS (22s, docs-only) | ☑ |
| Suite closed | #359, merged `691cf788`; D1–D4 remain deferred | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-layer change detection for code PRs | self | Reliability | run backend/frontend/agent stages only for their changed trees; keep the full pipeline as the fallback | open |
| D2 | Dedicated Jenkins build agent | current node bottleneck | Infrastructure | attach the incoming HP Z440 (E5-2697A v4, 64 GiB) as a Jenkins agent; reduce the controller executors | open |
| D3 | Expand the docs allowlist | self | Developer experience | add new doc roots only when they cannot affect code/test behavior | open |
| D4 | Tie the exclusion list and whitespace command to tests | review | Testing | add a mechanical guard when a new doc-contract test reads an allowlisted doc, and assert the full `git diff --check "origin/${CHANGE_TARGET}" HEAD` command | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Docs-only allowlist | narrow planning/docs / all `.md` | planning/docs + architecture/ai; fail closed on unknown | Default (no answer needed) |
| 2 | Unknown PR base | run full / fail | run full (conservative) | Default (no answer needed) |
