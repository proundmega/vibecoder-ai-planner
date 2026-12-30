---
id: "fg-152"
title: "Deterministic Planning Matrix Verification"
status: done
priority: "P2"
effort: "Medium"
scope: "Infra"
template: full
risk: "medium"
created: "2026-12-18"
updated: "2026-12-30"
pr: 600
branch: "feat/fg-152-planning-matrix-verification"
depends_on: ["fg-48", "fg-49", "fg-50", "fg-51"]
---

# 00 — Deterministic Planning Matrix Verification (fg-152)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

Chat-time planning verification runs commands from a suite's `03` matrix and
checks referenced tests/evidence, but the project only has structural/claim
checkers (`check-planning`, `check-templates`, `check-claims`) and
`scripts/verify-local.sh`. We can safely translate the mechanical slice into a
project script that parses allowlisted matrix commands, runs them without an
untrusted shell, verifies test references, and reports requirement-level
results.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for medium risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #598 merged as `1615ad17` | ☑ |
| Implementation merged | PR #600 (`4e3f64a1`; merged `6a2ff4ba`); OpenAPI sync PR #601 merged as `7ca5b81b` | ☑ |
| Verification results | `node --test planning/check-claims.test.js planning/check-planning.test.js planning/verify-matrix.test.js` 69 tests passed; `node planning/verify-matrix.js --suite fg-152` 5 passed; backend `npm test` 244 suites / 3422 tests passed (after PR #601 OpenAPI spec sync), lint 0 errors; frontend `npm test -- --run` 82 files / 803 tests, typecheck/build passed; `bash scripts/verify-local-agent.test.sh` 30 passed; `scripts/check-credential-hygiene.sh` clean; planning checks passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Structured machine-readable verification manifest instead of parsing Markdown command cells | self | Tooling | follow-up | open |
| D2 | Automatic execution for untrusted/live/network matrix commands in harness sandbox | self | Security | follow-up | open |
| D3 | Auto-checkout/remote verification of Results commit against GitHub PR SHA | self | CI | follow-up | open |
| D4 | Auto-running suite matrices for every changed planning suite in Jenkins | self | CI | follow-up | open |

## Decisions needed from the user

*No blocking decisions; the script will only run an explicit allowlist of local
test commands with `shell: false`, and unknown/live commands fail closed in
enforce mode unless `--dry-run` is used for inspection.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
