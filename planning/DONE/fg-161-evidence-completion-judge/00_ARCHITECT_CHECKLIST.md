---
id: "fg-161"
title: "Evidence-Based Completion Judge"
status: done
priority: "P2"
effort: "Medium"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-29"
updated: "2026-12-30"
pr: 642
branch: "feat/fg-161-evidence-completion-judge"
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
| FR1 | Add an opt-in completion-judge config (`HARNESS_GOAL_JUDGE=false` default; max audit rounds default 2, bounded 1–5; optional same-provider model override) and a dedicated tool-less judge session: `OpenCodeConfigWriter` gets an explicit judge/no-tools mode that denies every tool (including `sandbox_read`, `sandbox_grep`, `glob`, `todowrite`, bash/shell, sandbox_bash, question, task, webfetch) with no tools enabled. Prompt receives the ticket objective, planning requirement refs and a bounded transcript/evidence summary (completion claim, command outcomes, diff summary, key tool results; size-capped, redacted, delimited). Strict JSON verdict `{complete, score 0..1, missing}`; parse/schema failure or timeout fails closed to incomplete. | Config/prompt/parser/config-writer tests cover defaults/bounds/invalid values, all-tool denial in judge mode, transcript caps/redaction/delimiters, strict schema/trailing rejection and conservative parse failure. |
| FR2 | Integrate the judge in the live prompt phase, before the harness is closed and the sandbox destroyed: after the worker turn, run the judge; `complete=true` closes the harness, destroys the sandbox, runs the normal supervisor verification on the final tree and publishes only if verification passes. An incomplete verdict sends a bounded `missing` follow-up to the same still-open worker session and re-judges (max rounds); any follow-up edits are included in the final tree and must pass supervisor verification. Max rounds/timeout/parse failure/closed session fails the run without publishing (never target a closed session). Judge never edits, commits, pushes, approves or merges; calls are isolated, tracked in usage/budgets; disabled config preserves existing prompts/flow. | Processor tests cover judge-before-close order, complete publish after verification, incomplete live-session follow-up + re-judge + re-verification, max-round/no-publish, closed-session/parse/timeout failure, budget breach, usage attribution and disabled-path unchanged. |
| NFR1 | Token/operability cost is strictly bounded: the tool-less judge session has no repo/tool access or context beyond the capped evidence payload, runs at most `max_rounds` times, uses a configured model (default same provider/model or a configured cheaper profile), and never runs when disabled or the session is already closed. No backend schema/API/UI change; events use existing run failure/error fields without leaking content; existing prompt/processor/config-writer suites stay green. | Bounded-call/usage tests prove at-most-N judge calls and capped prompt size; config-writer all-tools-denied test; redaction/sentinel/no-secret-leak tests; disabled-path and existing prompt/processor regression tests pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The harness can start a second short OpenCode session with a new explicit no-tools config mode (existing review mode still permits read/grep/glob/todowrite) and send bounded prompt text through the existing client. | Judge needs another provider-call/config path; a read-only-but-tooled judge is not acceptable. | `OpenCodeConfigWriter` permissions, `OpenCodeClient`, `HarnessPromptRunner`, `ReviewHarnessClient`, fg-157 retired direct clients. |
| A2 | Worker transcript/evidence needed for the verdict is available from the existing event stream/run artifacts (completion text, command outcomes, diff summary) and can be capped/redacted. | Judge cannot see enough evidence and offers little value. | `HarnessTicketProcessor`, `HarnessEvent`/`OpenCodeUsage`, `DiffSummary`, `HarnessPayloadRedactor`/fg-42. |
| A3 | Follow-up prompts can run against the same live worker session before the existing close-before-verification/publish boundary; any follow-up edit lands in the tree the supervisor later verifies. | Judge must fail closed or require fg-40/reopen with re-verification instead of targeting a closed session. | `HarnessTicketProcessor` prompt/close/verify lifecycle, `OpenCodeClient` session API; existing close-before-publish invariant stays intact. |

## Change impact

Single-layer agent change: judge config, prompt/verdict parser, tool-less judge session runner, `OpenCodeConfigWriter` judge mode, prompt-phase loop ordering and tests; reuses existing provider/harness/usage/redaction/verification paths. No backend, database, API, frontend or planning-template changes. Default-off behavior is unchanged; extra cost is one short tool-less judge call per audit round, only when enabled.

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
| Plan merged | PR #637 merged as `2f66e880` | ☑ |
| Implementation merged | PR #642 (`10c5591b`; merged `5b13189e`) | ☑ |
| Verification results | `bash scripts/verify-local.sh` passed (agent 1691 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning checks); `GoalJudgePromptBuilderTest`, `GoalVerdictParserTest`, `GoalJudgeRunnerTest`, `OpenCodeConfigWriterTest`, `HarnessConfigTest`, `HarnessTicketProcessorTest` passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Hosted critic-style success scoring with issue-category labels (UI trends shared with fg-37/fg-46) | self | Observability | fg-37 / fg-46 | open |
| D2 | Judge calibration against `fg-37` evaluation corpus and per-project threshold tuning | self | Testing | follow-up | open |
| D3 | Cross-ticket/project-level goal judging and multi-agent continuation | self | Autonomy | fg-40 follow-up | open |

## Decisions needed from the user

*None. The judge is off by default and opt-in per agent/deployment; when enabled it uses a separate read-only session and capped evidence.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
