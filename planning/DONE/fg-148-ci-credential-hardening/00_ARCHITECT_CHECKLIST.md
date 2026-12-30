---
id: "fg-148"
title: "CI Credential Hardening"
status: done
priority: "P1"
effort: "Medium"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-30"
pr: 590
branch: "feat/fg-148-ci-credential-hardening"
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
| Implementation merged | PR #590 (`2a2eb9fe`; merged `2af78688`) | ☑ |
| Verification results | `bash scripts/check-credential-hygiene.test.sh` 16 tests passed; `bash scripts/check-credential-hygiene.sh` clean; backend CI/auth/privacy tests and `agent` `CiClientTest` passed; planning/claim checks clean | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Automated credential inventory/expiry dashboard for Jenkins/GitHub/provider credentials | self | Observability / Security | fg-148 follow-up | open |

## Decisions needed from the user

*No decision blocks this suite; PAT local mode remains an explicit disposable opt-in only.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
