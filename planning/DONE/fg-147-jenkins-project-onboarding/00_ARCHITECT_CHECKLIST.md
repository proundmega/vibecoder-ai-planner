---
id: "fg-147"
title: "Jenkins Project Onboarding Template"
status: done
priority: "P2"
effort: "Medium"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-30"
pr: 591
branch: "feat/fg-147-jenkins-project-onboarding"
depends_on: ["fg-140", "fg-145", "fg-141", "fg-146", "fg-148"]
---

# 00 — Jenkins Project Onboarding Template (fg-147)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Adding `planner-test` required a Jenkinsfile, converting a freestyle job to
Pipeline-from-SCM, preserving credentials, setting a consistent default branch,
and fixing a project repo branch override by hand. Repo profiles and
required-check settings were also manual. A repeatable onboarding template and
checklist are needed so a new repo can join Jenkins CI safely.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #584 merged as `48e2480f` | ☑ |
| Implementation merged | PR #591 (`cf985e5a`; merged `3e6fc595`) | ☑ |
| Verification results | `bash scripts/jenkins/onboard-project.test.sh` 22 tests passed; `bash scripts/check-credential-hygiene.sh` clean (2403 tracked files); local Jenkins outbound dry-run planned create for a nonexistent disposable job (no mutation); planning/claim checks clean | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Automatically create/manage GitHub branch protection required statuses | self | Security / Repository | fg-147 follow-up | open |

## Decisions needed from the user

*No decisions require user input; the sample Jenkinsfile uses fixed parameters plus an optional manual failure toggle.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
