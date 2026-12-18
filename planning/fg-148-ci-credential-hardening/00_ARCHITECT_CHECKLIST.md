---
id: "fg-148"
title: "CI Credential Hardening"
status: planned
priority: "P1"
effort: "Medium"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-17"
pr: null
branch: null
depends_on: ["fg-35", "fg-140", "fg-145"]
---

# 00 — CI Credential Hardening (fg-148)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The live pilot used a shared local Jenkins user/token and a long-lived GitHub
PAT in explicit local PAT mode. That is acceptable for a disposable smoke, but
production projects need repo-scoped GitHub App credentials, least-privilege
per-project Jenkins service accounts, safe defaults, rotation and cleanup
procedures, and guardrails against committing real tokens.

## Readiness gate (before implementation)

- [ ] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [ ] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [ ] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [ ] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [ ] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | pending | ☐ |
| Implementation completed | pending | ☐ |
| Verification results | pending | ☐ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Automated credential inventory/expiry dashboard for Jenkins/GitHub/provider credentials | self | Observability / Security | fg-148 follow-up | open |

## Decisions needed from the user

*No decision blocks this suite; PAT local mode remains an explicit disposable opt-in only.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
