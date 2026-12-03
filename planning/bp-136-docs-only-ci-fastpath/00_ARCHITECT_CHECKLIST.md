---
id: "bp-136"
title: "Docs-Only CI Fast Path"
status: in_review
priority: "P1"
effort: "Small"
scope: "Infra"
created: "2026-12-02"
updated: "2026-12-02"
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
| FR1 | Classify a PR as docs-only only when every changed path is in the docs/planning allowlist. | `scripts/ci-docs-only.sh` returns `docs` for `planning/**/*.md`, `PENDING.txt`, `HARNESS_ROADMAP.md`, root docs, `architecture/**/*.md` and `ai/**/*.md`; a code/script path returns `full`. |
| FR2 | A docs-only PR runs the planning and whitespace checks and skips heavy stages. | Jenkins runs `node planning/check-planning.js` and `git diff --check`; Setup/Checks/Cypress/Sandbox/Integration/Fleet are skipped. |
| NFR1 | Classification fails closed to the full pipeline. | An empty/unknown change list, a code/config/CI/script/test path, a mixed list, or an unresolved PR base runs the full pipeline. |
| NFR2 | Code/config/CI changes keep the full pipeline. | The existing full stages and their cleanup remain unchanged for non-doc changes. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The Jenkins GitHub PR build exposes `CHANGE_ID`/`CHANGE_TARGET` and a target ref. | The classifier falls back to the full pipeline. | Jenkinsfile `Classify Changes`; classification failure is logged and `DOCS_ONLY=false`. |
| A2 | The planning suite and root/index docs are the only files a closeout touches. | A closeout with code changes runs the full pipeline (safe). | Real docs-only PRs after rollout. |
| A3 | The heavy stages do not produce evidence the planning check needs. | A docs-only PR could miss a code-derived check; the allowlist excludes code. | Classifier tests; full pipeline unchanged for code. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, auth, permissions, agent | n/a — CI only | readiness gate |
| Jenkins | classify changes; docs-only check stage; `when` guards | `Jenkinsfile`, `scripts/ci-docs-only.sh` |
| Tests | classifier unit test; Jenkinsfile wiring test | `backend/src/__tests__/ciDocsOnly.test.js`, `agent/.../JenkinsfileCiCleanupTest.java` |
| Policy | `AGENTS.md` CI section | this PR |

## Readiness gate (before implementation)

- [x] Scope is CI-only and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #359 | ☐ |
| Implementation completed | #359; classifier + Jenkinsfile wiring | ☑ |
| Verification results | `03` Results (local tests; full Jenkins build; docs-only smoke after merge) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-layer change detection for code PRs | self | Reliability | run backend/frontend/agent stages only for their changed trees; keep the full pipeline as the fallback | open |
| D2 | Dedicated Jenkins build agent | current node bottleneck | Infrastructure | attach the incoming HP Z440 (E5-2697A v4, 64 GiB) as a Jenkins agent; reduce the controller executors | open |
| D3 | Expand the docs allowlist | self | Developer experience | add new doc roots only when they cannot affect code/test behavior | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Docs-only allowlist | narrow planning/docs / all `.md` | planning/docs + architecture/ai; fail closed on unknown | Default (no answer needed) |
| 2 | Unknown PR base | run full / fail | run full (conservative) | Default (no answer needed) |
