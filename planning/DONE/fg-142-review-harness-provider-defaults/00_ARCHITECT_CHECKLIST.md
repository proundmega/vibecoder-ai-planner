---
id: "fg-142"
title: "Review Harness Provider Defaults"
status: done
priority: "P1"
effort: "Small"
scope: "Agent"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-30"
pr: 587
branch: "feat/fg-142-review-harness-provider-defaults"
depends_on: ["fg-31", "fg-138", "fg-140", "fg-145"]
---

# 00 — Review Harness Provider Defaults (fg-142)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The agent Compose definition did not forward `REVIEW_HARNESS_MODE`, so a local
reviewer defaulted to the legacy direct-API reviewer. With `opencode-go`, that
path omits the required `x-opencode-session` header and loops with
`MissingSessionID` 400 errors, posting noisy ticket messages until the harness
reviewer is enabled manually.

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
| Implementation merged | PR #587 (`e3ee4c49`; merged `05b779e6`) | ☑ |
| Verification results | Agent `mvn -B test` 1622 tests (10 Docker integration skipped), 0 failures; backend `npm test` 239 suites / 3371 tests passed; `agentReviewComposeWiring.test.js` + `AgentAppReviewModeTest` passed; backend lint 0 errors; planning/claim checks clean | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Remove the legacy direct-API reviewer once all providers have harness parity | fg-31 D4 | Maintenance | DONE/fg-157-retire-legacy-reviewer | done — via fg-157 (#616, `a214872c`) |

## Decisions needed from the user

*No decisions require user input; explicit `REVIEW_HARNESS_MODE` values remain supported.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
