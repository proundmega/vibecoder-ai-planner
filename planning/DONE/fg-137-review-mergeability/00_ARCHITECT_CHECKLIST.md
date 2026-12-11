---
id: "fg-137"
title: "Reviewer Mergeability Gate"
status: done
priority: "P3"
effort: "Small"
scope: "Agent"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 523
branch: "feat/fg-137-review-mergeability"
depends_on: ["fg-31", "fg-36"]
---

# 00 — Reviewer Mergeability Gate (fg-137)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-36 D1 asks the reviewer to check mergeability before reviewing. The backend
already normalizes the PR state (`GET /git/{ticketId}/review/mergeability`:
`clean`, `conflict`, `behind`, `blocked`, `unstable`, `draft`, `unknown`,
`unsupported`), and the fg-31 reviewer processor runs before the model. This
slice adds the processor gate so a conflicted, draft or still-computing branch
is never reviewed, while CI states stay reviewable.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The reviewer skips with a retryable reason (no verification, no model run, no completed attempt) when mergeability is `conflict`, `draft` or `unknown`; `clean`, `behind`, `blocked`, `unstable`, `unsupported` and an unconfigured gate proceed. | Processor unit tests assert SKIPPED for the three states with verification and harness untouched, and COMPLETED for the allowed states. |
| FR2 | A mergeability read failure fails closed with a distinct reason. | Processor test throws from the gate and asserts FAILED with `mergeability check failed`. |
| NFR1 | Agent-only; no backend, API or generated-client change, and the default (no gate) preserves today's behavior. | Offline `mvn test` passes; no backend diff. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Only `conflict`, `draft` and `unknown` make a review misleading; CI states are covered by the supervisor verification gate. | Reviews are skipped unnecessarily. | The state list and rationale are pinned in `blocksReview` and its test. |
| A2 | A skipped review is retryable because no completed attempt is written. | The ticket would never be re-reviewed. | The check runs before the verification/model, and SKIPPED writes no attempt. |
| A3 | The production wiring passes the backend state; until the review loop is wired (fg-31 D5) the gate is exercised by tests. | No runtime effect yet. | Noted as deferred D1. |

## Change impact

Adds `ReviewTicketProcessor.MergeabilityGate`, the gate check after the
attempt gate, and constructor overloads. No behavior change with the default
`MergeabilityGate.none()`.

Failure modes and security:

- A conflicted diff cannot produce a false `approve`; a read failure fails
  closed so the reviewer never guesses.
- The gate holds no credentials and performs no I/O itself.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or API-contract change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #523; feature `9f335141`; merge head `5d154acf` (on top of fg-47 `743e571e`) | ☑ |
| Verification results | `03` → Results (agent `mvn -o test` 1377, processor 21; backend 3056; frontend 748/75); Jenkins PR-523 #3 (`078b397d`) SUCCESS; merged as `5d154acf`; merged-tree agent 21, planning 0 warnings | ☑ |
| Merge | #523 merged `5d154acf`; fg-36 D1 closed (processor gate; state wired by `fg-138` #528); fg-137 D1 closed by fg-138, D2 remains deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Supply the backend mergeability state from the wired review loop | self | Integration | done in `fg-138` (#528, `7736077b`): `ReviewWorker` passes `getReviewMergeability` to the processor gate | done (fg-138, `8331217d`) |
| D2 | Add bounded retry/backoff for `unknown` instead of waiting a full poll | self | Performance | follow-up; `unknown` resolves in seconds on GitHub | open |

## Decisions needed from the user

*None; the three blocking states are the misleading ones and the rest defer to verification.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
