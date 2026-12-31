---
id: "fg-151"
title: "Review Attestation Gate and External Merge Reconciliation"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-18"
updated: "2026-12-30"
pr: 599
branch: "feat/fg-151-review-attestation-gate-and-external-merge"
depends_on: ["fg-31", "fg-36", "fg-38", "fg-47", "fg-51", "fg-54", "fg-149", "fg-150"]
---

# 00 — Review Attestation Gate and External Merge Reconciliation (fg-151)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The backend owns merge authority, but the merge gate does not prove that an
approved reviewer actually reviewed the exact current head SHA. GitHub PR
reviews cannot be enforced with one account. Instead the backend must require
a policy-qualified agent reviewer attestation for the exact head SHA, accept
the same account when reviewer/writer sessions differ, record configured
models, and reconcile PRs merged externally with an explicit
"This was merged externally" notice.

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
| Plan merged | PR #598 merged as `1615ad17` | ☑ |
| Implementation merged | PR #599 (`a648eb2e`, `d7093b66`, `dee403a7`; merged `a78e2935`); OpenAPI sync PR #601 merged as `7ca5b81b` | ☑ |
| Verification results | Backend `npm test` 244 suites / 3422 tests passed; targeted gate/project/identity/store/merge/queue/phase/route tests 354 tests passed; backend lint 0 errors; migration 090 apply+rollback SQL verified against PostgreSQL in a rolled-back transaction; frontend `npm test -- --run` 82 files / 803 tests passed; typecheck/lint/build passed; planning checks passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Provider-side commit status/required check to block direct provider-UI merges outside our app | user decision | Integration | follow-up suite | open |
| D2 | Propagate OpenCode reviewer session ID explicitly (current session identity is the authenticated runtime ID, with optional body `sessionId`) | self | Identity | follow-up | open |
| D3 | Per-project reviewer model allowlist/routing UI beyond runtime `model_id` binding | self | UX | follow-up | open |
| D4 | Provider-neutral automated review comment publishing for non-GitHub providers (fg-138 D6) | prior | Integration | fg-138 D6 | open |
| D5 | Human-reviewer exception policy and manual waiver workflow | self | Process | follow-up | open |

## Decisions needed from the user

*Resolved: one GitHub account is acceptable; same account is allowed when
reviewer and writer are distinct sessions. Distinct session is enforced by
default, distinct model is configurable. External merges are reconciled with a
note and audit rather than blocked. Provider-side status enforcement is
deferred (`D1`).*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
