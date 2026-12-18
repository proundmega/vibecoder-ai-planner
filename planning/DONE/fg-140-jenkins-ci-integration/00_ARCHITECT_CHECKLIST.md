---
id: "fg-140"
title: "Jenkins CI Integration Broker"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-17"
pr: 583
branch: "feat/fg-140-jenkins-ci-integration"
depends_on: ["fg-35", "fg-36", "fg-54", "fg-139"]
---

# 00 — Jenkins CI Integration Broker (fg-140)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`, operations in `05_RUNBOOK.md`.

## Why this ticket exists

The harness can publish a PR, run local sandbox verification and gate canary
auto-merge on Git-provider checks, but it cannot trigger a project's Jenkins
job, track the resulting build, or read bounded failure logs. Projects whose CI
lives in Jenkins must currently mirror results into GitHub statuses or leave
the harness flow. This suite adds a project-scoped Jenkins credential and a
backend broker so authenticated runtimes can trigger allowlisted jobs and read
redacted logs without receiving Jenkins credentials directly.

## Relationship to fg-36 / fg-139

This suite extends the existing check gate (`GitProjectService.getReviewChecks`,
`MergeService.gateChecks`, `AutonomyGateService.collectEvidence`) with an
optional Jenkins check source. It does not change the merge queue, expected-head,
actor-separation, final-diff, kill-switch or canary contracts owned by `fg-36`
and `fg-139`; projects without a Jenkins config keep their current behavior.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Independent planning review and human approval complete (#582).
- [x] No implementation starts before the planning PR merges and the human gate approves.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #582 merged as `5dbe7cbd` | ☑ |
| Implementation merged | PR #583 merged as `c9d8ae1f` | ☑ |
| Verification results | Review-fix SHAs `228a2c3e`/`fe83c61b`: backend 235 suites/3354 tests, coverage + lint; frontend 80 files/783 tests, lint + typecheck + build; agent 124 suites/1619 tests; real-PG `ciJenkins`, `harnessRuns`, `fixQueue`, `fixQueueRequirements`, `fixRequest` integration suites; planning + generated API checks | ☑ |
| Live validation | `planner-test` PR #25 at head `94afd7bc`: ticket #1, Jenkins build #7 SUCCESS, review attempt approve, CI gate success at exact head SHA; no tokens/secrets recorded | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `05` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Full CI dashboard: ticket build history, log viewer/streaming and retry controls in the UI | self | UI / Observability | fg-140 follow-up | open — first delivery exposes config UI plus broker APIs |
| D2 | Post-merge Jenkins verification of the merge commit and rollback integration | self | Reliability | fg-140 follow-up | open — first delivery gates pre-merge review/autonomy checks |
| D3 | Provider-neutral CI adapters beyond Jenkins (GitLab CI, GitHub Actions, generic webhook/polling) | self | Providers | fg-140 follow-up | open — first delivery defines a narrow `jenkins` provider seam |
| D4 | Author-defined Jenkins job templates, arbitrary parameter mappings and pipeline creation | self | Automation | fg-140 follow-up | open — first delivery sends fixed ticket/SHA parameters to allowlisted jobs only |
| D5 | Build/audit retention cleanup, dashboards and alerting beyond append-only events and basic counters | self | Operations | fg-140 follow-up | open — retention defaults recorded when implementation lands |
| D6 | Direct model-callable CI shell/tool exposing arbitrary Jenkins operations | self | Security | fg-140 follow-up | open — broker routes stay bounded and runtime orchestration owns trigger/log access |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Trigger ownership | backend automatic on publish + retry route / agent-only trigger | backend automatic on publish with allowlisted retry route | Assumed: backend automatic + retry |
| 2 | Credential scope | per-project Jenkins service account / shared deployment credential | per-project encrypted credential | Assumed: per-project credential |
| 3 | Result delivery | webhook + polling fallback / polling only | signed webhook with polling reconciliation, optional secret generated/rotated backend-side and immediate invalidation | Assumed: optional webhook + polling |
| 4 | First-delivery UI | config panel only / config + build/log viewer / API only | config panel with required-check and webhook-secret controls; log viewer deferred (`D1`) | Assumed: config panel |

## Completion gate

- [x] Every requirement is met and traced in `03`.
- [x] `03` matrix is green and has a dated Results row at the reviewed SHA.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
