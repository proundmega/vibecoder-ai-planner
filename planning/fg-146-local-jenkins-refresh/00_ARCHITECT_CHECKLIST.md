---
id: "fg-146"
title: "Local Jenkins Refresh Automation"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-17"
pr: 589
branch: "feat/fg-146-local-jenkins-refresh"
depends_on: ["fg-140", "fg-145"]
---

# 00 — Local Jenkins Refresh Automation (fg-146)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The local Jenkins instance has no public IP or inbound GitHub webhook. For
`vibecoder-ai-planner`, a cron job scans open PRs and triggers Jenkins; the
`planner-test` smoke added a bespoke second script under `~/.config/opencode`.
Multiple repos need one configurable, safe refresh mechanism that avoids
duplicate builds and secret leakage.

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
| Implementation completed | PR #589 (`bddd19c7`, includes `cedeb3d0`) | ☐ |
| Verification results | `bash scripts/jenkins/refresh-projects.test.sh` 16 tests passed (FR1-FR4/NFR1-NFR3); planning/claim checks clean | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Optional desktop/chat alert when refresh repeatedly fails | self | Observability | fg-146 follow-up | open |

## Decisions needed from the user

*No decision blocks this suite; polling remains the default for local Jenkins.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
