---
id: "fg-158"
title: "Lightweight Spec Convergence and Clarify"
status: done
priority: "P2"
effort: "Small"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-29"
updated: "2026-12-30"
pr: 641
branch: "feat/fg-158-spec-convergence-clarify"
depends_on: ["fg-31", "fg-51", "fg-55"]
---

# 00 — Lightweight Spec Convergence and Clarify (fg-158)

> **Light suite.** Owns status, requirements, assumptions, change impact, gates,
> deferred scope and decisions. Design lives in `03` only when a step needs it.

## Why this ticket exists

The worker cannot ask a bounded set of clarifying questions before editing
(even though `fg-55`'s question loop exists), and the reviewer does not
systematically classify whether an implementation is missing, partial,
contradictory or beyond intent. We want `clarify` and `converge` as small
prompt/loop improvements inside the harness, not new templates or model calls.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Clarify before implement: when `HARNESS_QUESTION_LOOP` is enabled, the worker prompt asks the model to scan the ticket and planning docs for blocking ambiguities and, only if needed, ask at most 5 targeted questions through the existing `question` tool. Each question carries a recommended option/short answer and one-line rationale; answers are used before editing. No questions are asked when the loop is disabled, no blocking ambiguity exists or the ticket has no ambiguity. | Prompt/config tests cover enabled vs disabled instructions, max-5 cap, recommendation/rationale wording, skip-when-clear behavior and no-question fallback; existing `QuestionBridge`/question-loop tests stay green; answers remain normal question/answer events with no new persistence. |
| FR2 | Convergence check in the existing review pass: the reviewer prompt asks for read-only spec-convergence findings that classify gaps as `missing`, `partial`, `contradicts` or `unrequested`, cite the source requirement/acceptance/planning section and carry a severity. Clean/converged output adds no findings; findings never edit code, docs or planning files. Findings flow through the existing review finding/fix path using existing message/suggestion fields. | `ReviewPromptBuilder`/`ReviewResultParser` tests cover all four gap types, source-ref and severity rendering, clean case with zero added findings, tickets without numbered requirements skipping cleanly, bounded output and existing review/fix round-trip; no backend/DB/API change. |
| NFR1 | Default-safe and lightweight: no new template or planning document; clarify rides existing `HARNESS_QUESTION_LOOP`, convergence is controlled by a new agent env flag default off (`HARNESS_SPEC_CONVERGENCE=false`), and disabled paths preserve existing prompts/results/behavior. No extra model invocation, schema/API/UI change, secret exposure or unbounded prompt growth. | Existing prompt/review/question/config suites pass; disabled-path assertions show unchanged prompts and results; config tests reject invalid flag values; untrusted-content delimiters and existing size budgets remain intact. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `fg-55` question loop and `QuestionBridge` already let a worker ask and resume on a human answer; `PromptBuilder` owns worker instructions and `ReviewPromptBuilder`/`ReviewResultParser` own review instructions/results. | More plumbing or a separate pass is needed, expanding scope. | Existing harness question/prompt/review tests and code paths. |
| A2 | Convergence findings can be carried in existing review finding fields (message/suggestion) without changing `ReviewFindingStore` or the DB schema. | A backend/API migration would break the single-layer/light scope. | `ReviewFindingStore.normaliseFindings` fields and review worker tests. |
| A3 | Planning suites may omit numbered requirements (free-form/draft tickets); convergence must skip cleanly instead of inventing a spec. | The reviewer would fabricate requirements or fail valid tickets. | Mixed ticket fixtures and existing traceability/review tests. |

## Change impact

Single-layer agent change: worker/reviewer prompts, opt-in convergence env
parsing, review result helpers and tests; no backend, DB, frontend, API,
permission or template changes. Disabled behavior stays compatible.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #636 merged as `5f5a3582` | ☑ |
| Implementation merged | PR #641 (`ea7c66bf`, `063803ff`; merged `8d94414a`) | ☑ |
| Verification results | `bash scripts/verify-local.sh` passed (agent 1665 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning checks); targeted prompt/review/config/worker tests passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Append remaining convergence gaps as tasks to a task artifact (append-only converge loop) once the `fg-40` task-plan convention exists | self | Autonomy | fg-40 follow-up | open |
| D2 | Planning-phase clarify for the dedicated planner runtime once its claim path lands | self | Autonomy | fg-40 follow-up | open |
| D3 | Standalone cross-artifact analysis and requirements-quality checklist commands | self | Review | follow-up | open |

## Decisions needed from the user

*None. Both behaviors are opt-in; defaults preserve current runs.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
