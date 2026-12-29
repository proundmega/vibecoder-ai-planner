---
id: "fg-37"
title: "Agent Evaluation Harness"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-10-31"
updated: "2026-12-17"
pr: 580
branch: "docs/fg-37-done"
depends_on: ["fg-30", "fg-31", "fg-32", "fg-34", "fg-38", "fg-53", "fg-54"]
---

# 00 — Agent Evaluation Harness (fg-37)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`. For a small single-layer ticket use
> `planning/lightweight/`.

## Why this ticket exists

Harness changes (prompts, models, permissions, verification commands, budgets)
are currently validated only by unit tests and one-off benchmarks. There is no
pinned task corpus, objective grader, reproducible metrics, reviewer
calibration or regression gate, so model/prompt changes cannot be compared
reliably. This suite builds the evaluation harness that measures those changes
without weakening the sandbox, test-integrity or redaction boundaries.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for medium/high risk.
- [x] `03` has a verification-matrix row for every requirement; tests will carry
      the requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Planning refresh PR merged (#572) and the human gate approved implementation.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #572 | ☑ |
| Slice 1 (manifest/corpus) | PR #573 (merged `a3e47910`) | ☑ |
| Slice 2 (grader/metrics) | PR #574 (merged `bbd407d3`) | ☑ |
| Slice 3 (runner/CLI/report) | PR #575 (merged `a611ed8b`) | ☑ |
| Slice 4 (adversarial fixtures/scoring) | PR #576 (merged `2eeea15c`) | ☑ |
| Slice 5 (backend storage/ingest/reports) | PR #577 (merged `4efad310`) | ☑ |
| Slice 6 (A/B comparison + local gate) | PR #578 (merged `92933d20`) | ☑ |
| Slice 7 (reviewer calibration) | PR #579 (merged `0c819e60`; code `43e7886d`) | ☑ |
| Implementation merged | Slices 1–7 merged (PRs #573–#579; plan #572) | ☑ |
| Verification results | `03` Results — agent 1609 / backend 3297 / frontend 774 tests; eval-gate 41; planning checks | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | E2E report/trend dashboard UI | bp-99/frontend follow-up | UI | fg-37 follow-up | open — JSON/Markdown report and backend trend API shipped in #577; dashboard UI remains deferred |
| D2 | Optional LLM judge for style/maintainability (share judge runner/calibration with fg-161; goal-completion judge is owned there) | self | Quality | fg-37 follow-up / fg-161 | open — objective hard checks shipped in slices 1–4; optional judge remains deferred |
| D3 | Live nightly full-corpus execution with production provider credentials | self | CI / Operations | operator follow-up | open — runner, fast gate and deterministic fixtures shipped in slices 1–6; live nightly scheduling is an operator deployment step |
| D4 | Per-task hidden test suites and per-line removed-test analysis for modified tests | self | Grading | fg-37 follow-up | open — initial corpus uses objective checks and explicit test-file integrity rules; hidden tests and deleted-test-line review stay deferred |
| D5 | Wire the fast eval regression gate into Jenkinsfile/CI | self | CI / Security | operator/human follow-up | open — local `scripts/eval-gate.sh` shipped in PR #578; `Jenkinsfile` is a protected path for the agent, so CI wiring remains deferred |
| D6 | Streaming/Myers line diff fallback for large files | PR #575 review | Grading | fg-37 follow-up | open — when the LCS matrix would exceed 1M cells, the conservative fallback treats all new lines as added, which can over-count added lines and raise false-positive tamper checks on very large files |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Initial corpus source | external real-repo corpus first / deterministic local fixtures + this repo's internal tasks | deterministic fixtures + internal tasks first | Assumed: fixtures + internal tasks |
| 2 | A/B minimum sample size | 5 / 10 / configurable | configurable `EVAL_AB_MIN_TASKS`, default 5 | Assumed: configurable default 5 |
| 3 | Regression thresholds | 5pp pass-rate drop / 20% cost rise | configurable `EVAL_MAX_PASS_RATE_DROP` (0.05), `EVAL_MAX_COST_INCREASE` (0.20), fail closed on invalid values | Assumed defaults |
| 4 | LLM judge in first delivery | include / defer | defer to `00` D2 | Assumed: defer |

## Completion gate

- [x] Every `FR*`/`NFR*` requirement is met and traced in `03`.
- [x] `03` matrix is green and has a dated Results row with the reviewed SHA.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
