---
id: "fg-157"
title: "Retire the Legacy Direct-API Reviewer"
status: done
priority: "P1"
effort: "Medium"
scope: "Agent"
template: full
risk: "high"
created: "2026-12-25"
updated: "2026-12-30"
pr: 616
branch: "feat/fg-157-retire-legacy-reviewer"
depends_on: ["fg-31", "fg-112", "fg-113", "fg-138", "fg-142"]
---

# 00 — Retire the Legacy Direct-API Reviewer (fg-157)

> **Full suite.** Owns status, readiness, deferred scope and user decisions.
> Requirements live in `01`, design in `02`, verification/results in `03`.

## Why this ticket exists

The legacy direct-API reviewer still sits behind `REVIEW_HARNESS_MODE` and
`REVIEW_LEGACY_SHADOW`. It is the only remaining path that can write a ticket
to `done` from review and bypasses the harness safety model. This suite proves
provider parity, makes `ReviewWorker` the sole reviewer path, and deletes the
rollout flags plus the legacy `ReviewProcessor`/direct-provider stack.

## Relationships

- `fg-142` D1, `fg-138` D3, `fg-31` D4 and `fg-113` D3 own the shared
  legacy-reviewer removal/follow-ups; this suite delivers that shared scope.
- `fg-112`/`fg-113` own the OpenCode harness/API baseline used by review.
- `fg-54` runtime/grant enforcement, `fg-51` review attestation and `fg-47`
  second-pass behavior remain authoritative and unchanged.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry
      the requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #615 merged as `92dd6f1e` | ☑ |
| Implementation merged | PR #616 (`0de509c9`; merged `a214872c`) | ☑ |
| Verification results | `03` Results row — agent 1623 tests (0 failures, 10 skipped); backend/frontend suites; verify-matrix preflight 0 errors | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Automatic OpenCode API version detection / `HARNESS_OPENCODE_API` removal | fg-112 D2 | Agent config | follow-up | open |
| D2 | Live credentialed review smoke against every third-party provider family | self | Testing | follow-up | open |
| D3 | Remove remaining compatibility env aliases (`GIT_AUTH_MODE`, `GIT_TOKEN`, `LOCAL_GIT_ROOT`, `AGENT_POOL_LEASE_MODE`) after deprecation | self | Maintenance | follow-up | open |

## Decisions needed from the user

*No blocking decisions: remove the legacy reviewer for every supported provider
once the parity matrix passes; rollback is a normal revert with no schema or
data migration.*

## Completion gate

- [x] Every requirement is met and traced in `03` at the reviewed SHA.
- [x] `03` matrix is green and has a dated Results row.
- [x] No live code/config/docs reference the retired reviewer flags or class.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merges and is moved to `DONE/`.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved and deferred register is current.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
