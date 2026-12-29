---
id: "fg-161"
title: "Evidence-Based Completion Judge"
status: planned
priority: "P2"
effort: "Medium"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-29"
updated: "2026-12-29"
pr: null
branch: null
depends_on: ["fg-31", "fg-37", "fg-38", "fg-41", "fg-51", "fg-55", "fg-158"]
---

# 00 — Evidence-Based Completion Judge (fg-161)

> **Light suite.** Owns status, requirements, assumptions, change impact, gates,
> deferred scope and decisions. Design lives in `03` only when a step needs it.

## Why this ticket exists

A worker finishes when it decides it is done; supervisor verification runs
commands but does not audit whether the evidence covers the ticket objective.
OpenHands' goal loop adds an independent judge that requires verifiable evidence
and re-prompts with what is missing. A bounded, opt-in judge catches premature
"done" without changing default runs.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add an opt-in completion-judge config (`HARNESS_GOAL_JUDGE=false` default; max audit rounds default 2, bounded 1–5; optional model/profile override) and a separate short read-only judge session/prompt (no repo tools, no edits/publish) that receives the ticket objective, planning requirement refs and a bounded transcript/evidence summary (assistant completion claim, verification command outcomes, diff summary, key tool results; size-capped, secrets redacted, untrusted content delimited). Strict JSON verdict `{complete, score 0..1, missing}`; parse/schema failure or timeout fails closed to incomplete. | Config/prompt/parser tests cover defaults/bounds/invalid values, transcript/size caps, secret delimiters/redaction, strict schema/unknown/trailing rejection and conservative parse failure. |
| FR2 | Integrate the judge at run finish after supervisor verification: when enabled and verification passes, a `complete=true` verdict allows the normal publish path; an incomplete verdict sends a bounded `missing` follow-up to the existing worker session (or starts a bounded continuation) up to the configured rounds, then fails the run without publishing if still incomplete. Judge never edits, commits, pushes, approves or merges; judge model calls are isolated, tracked in usage/budgets and budget breaches still stop/fail; disabled config preserves existing prompts/flow. | Processor tests cover complete publish, incomplete re-prompt loop, max-round failure with no publish, verification-failure skips judge, timeout/parse failure, budget breach, usage attribution and disabled-path unchanged; existing suite passes. |
| NFR1 | Token/operability cost is strictly bounded: judge session has no tools or repo context beyond the capped evidence payload, runs at most `max_rounds` times, uses a configured model (default same provider/model or a configured cheaper profile), and never runs when disabled/verification failed. No backend schema/API/UI change; events use existing run failure/error or diagnostics fields without leaking content; agent tests and existing harness suites stay green. | Bounded-call/usage tests prove at-most-N judge calls and capped prompt size; redaction/sentinel/no-secret-leak tests; disabled-path and existing prompt/processor regression tests pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The harness can start a second short OpenCode session (read-only, no tools) and send bounded prompt text through the existing harness client. | Judge needs another provider-call path (and backend policy/cost plumbing). | `OpenCodeClient`, `HarnessPromptRunner`, `ReviewHarnessClient`, fg-157 retired direct clients. |
| A2 | Worker transcript/evidence needed for the verdict is available from the existing event stream/run artifacts (completion text, command outcomes, diff summary) and can be capped/redacted. | Judge cannot see enough evidence and offers little value. | `HarnessTicketProcessor`, `HarnessEvent`/`OpenCodeUsage`, `DiffSummary`, `HarnessPayloadRedactor`/fg-42. |
| A3 | A follow-up prompt to the existing worker session or a bounded continuation preserves enough context to address `missing` without a new orchestration model. | Multi-round refinement needs `fg-40` task orchestration or extra context plumbing. | `OpenCodeClient.sendPrompt`/message API, session lifecycle, `HarnessPromptRunner`; `fg-40` only if continuation is not enough. |

## Change impact

Single-layer agent change: judge config, prompt/verdict parser, judge session runner, run-finish integration and tests; uses existing provider/harness/usage/redaction paths. No backend, database, API, frontend or planning-template changes. Default-off behavior remains unchanged; extra token cost is one short no-tools judge call per audit round, only when enabled.

## Readiness gate (before implementation)

- [ ] Scope is one layer and the root cause is understood.
- [ ] Every requirement has a testable acceptance statement.
- [ ] Assumptions are listed (or explicitly none) with a validation path.
- [ ] The verification command/test is identified.
- [ ] No API, database, auth, migration or agent-boundary change is involved.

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
| D1 | Hosted critic-style success scoring with issue-category labels and UI trends | self | Observability | follow-up | open |
| D2 | Judge calibration against `fg-37` evaluation corpus and per-project threshold tuning | self | Testing | follow-up | open |
| D3 | Cross-ticket/project-level goal judging and multi-agent continuation | self | Autonomy | fg-40 follow-up | open |

## Decisions needed from the user

*None. The judge is off by default and opt-in per agent/deployment; when enabled it uses a separate read-only session and capped evidence.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
