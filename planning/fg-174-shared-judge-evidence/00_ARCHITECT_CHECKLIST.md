---
id: "fg-174"
title: "Shared Goal-Judge Evidence Collector Extraction"
status: in_review
priority: "P2"
effort: "Small"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-30"
updated: "2026-12-30"
pr: 653
branch: "feat/fg-166-shared-judge-evidence"
depends_on: ["fg-166"]
---

# 00 — Shared Goal-Judge Evidence Collector Extraction (fg-174)

> **Light suite.** Owns status, requirements, assumptions, change impact,
> gates, deferred scope and decisions. Design detail lives in `03` where a step
> needs it. `01`/`02` are intentionally omitted.

## Why this ticket exists

fg-166 D2: PR #652 added task-boundary completion-judge evidence collection
inside `WorkTaskHarnessExecutor.TaskRunMonitor` while `HarnessTicketProcessor`
kept a near-duplicate implementation. The two paths had drifted: the taskless
processor built an unredacted tool summary, truncated the tool output snippet
to 400 chars before redacting, and only then redacted the assembled summary, so
a credential straddling the cut could survive as a partial token. Extracting a
shared, tested, thread-safe collector gives both judge paths identical bounds,
redaction ordering, dedupe and parsing behavior with one owner.

## Relationships

- **`fg-166` (D2 owner):** this suite closes the shared evidence-collector
  extraction between the taskless and task judge processors. fg-166 and fg-161
  docs are not rewritten; their behavior and tests remain authoritative.
- **`fg-161`:** owns the completion-judge prompt/runner/verdict contract; this
  suite only changes how the worker evidence snapshot is collected.
- **`fg-174` PR base:** the implementation PR is stacked on
  `feat/fg-166-multi-agent-qa-judge` (#652) so the diff is only this follow-up
  while #652 is open; retarget to `master` after #652 merges.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Provide a shared, thread-safe `GoalJudgeEvidenceCollector` in `com.vibecode.agent.harness` that owns the completion claim (redacted tail, 8,000 chars), bounded command-outcome and key tool-result lists (20 entries each, 500-char redacted entries), deduped terminal call ids (cap 200, oldest evicted), `observe`/`reset`/`snapshot`/accessors, and static/normalized parsing helpers (tool status, evidence summary, output snippet 400 chars, assistant evidence text) with an injected redactor. Refactor both `WorkTaskHarnessExecutor` and `HarnessTicketProcessor` to use it, removing duplicated fields, locks and helper methods while preserving bounds, event/usage ordering and both judge flows. | Unit tests prove bounded lists/claim tail, call-id dedupe/cap, parser shape variants, reset/snapshot isolation and concurrent observation; both processors compile and their existing/updated judge tests pass with no duplicated evidence fields/methods. |
| FR2 | Redact before truncation consistently in both paths. Tool output is redacted before whitespace compaction/400-char truncation; each summary field and the assembled summary are redacted before the 500-char bound; completion claims are redacted before the 8,000-char tail. Ticket-level redaction keeps `HarnessTicketProcessor.redactWithProvider` semantics (`HarnessPrivacyGuard.forStorage(redactor.redact(...))`); task-boundary redaction keeps the executor secret redactor. No raw secret or truncated `ghp_...` boundary fragment reaches a judge prompt. | Collector tests cover secret-straddling boundaries for output snippet, 500-char tool entry and 8,000-char claim tail; taskless and task judge regression tests emit boundary-straddling secrets and assert the judge prompt contains no secret/prefix fragment and keeps the redacted evidence. |
| NFR1 | Thread safety and compatibility: collector state is guarded so concurrent event observations never corrupt state or exceed bounds; default-off/taskless/task judge semantics, event types, usage reporting, prompt structure and existing fg-161/fg-166 behavior are unchanged; no API, DB, schema, permission or frontend change and no secret is logged or prompted. | Concurrent observation test passes; targeted and full agent suites green; `git diff --check` and planning checks clean; no migration or backend/frontend changes. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Neither processor needs its private evidence fields/methods exposed to other classes; only behavior consumed by `GoalJudgePromptBuilder.Request` and judge-loop tests matters. | Refactor could break an external/package seam or test. | `mvn test` compile plus `WorkTaskGoalJudgeTest`, `HarnessTicketProcessorTest`, `WorkTaskHarnessExecutorTest`, `WorkTaskModeTest`. |
| A2 | Injecting a `Function<String,String>` redactor preserves ticket `redactWithProvider` and task executor redactor behavior while allowing the collector to enforce redact-before-truncate ordering centrally. | Ticket PII/storage redaction or task secret redaction semantics change. | `HarnessTicketProcessorTest.goalJudgeToolEvidenceAndClaimRedactBeforeTruncation`, `WorkTaskGoalJudgeTest.NFR1_taskJudgeToolEvidenceRedactsBeforeTruncation`, `GoalJudgeEvidenceCollectorTest`. |
| A3 | The existing constants are the intended bounds: 8,000-char claim tail, 20 entries per list, 200 recorded call ids, 500-char tool entries and 400-char output snippets. | Evidence budget behavior changes or prompt size/coverage regresses. | Shared constants asserted by `GoalJudgeEvidenceCollectorTest`; existing fg-166 judge tests remain green. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Agent/harness | New shared `GoalJudgeEvidenceCollector`; `WorkTaskHarnessExecutor` and `HarnessTicketProcessor` delegate evidence collection to it and drop duplicated fields/helpers. | New collector + targeted tests. |
| API / routes | None. | No request/response or route changes. |
| Database / migrations | None. | No schema or migration changes. |
| Frontend | None. | No UI/client changes. |
| Permissions / jobs | None; judge remains default-off via existing `HARNESS_GOAL_JUDGE`. | Existing fg-161/fg-166 judge tests. |
| Downstream | None; published `GoalJudgePromptBuilder.Request` contract unchanged. | Existing prompt builder tests and judge tests. |
| Rollback | Revert the extraction commit; no data migration or persisted-state rollback. | n/a. |

## Readiness gate (before implementation)

- [x] Scope is one layer (agent harness) and the root cause (duplicated collector plus truncate-before-redact drift) is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with validation paths.
- [x] The verification command/test is identified (`cd agent && mvn -B -q test`, focused collector/processor tests).
- [x] No API, database, auth, migration or agent-boundary policy change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | n/a (bundled with implementation PR #653) | ☐ |
| Implementation completed | PR #653 (`1247bffc`) | ☑ |
| Verification results | `03` Results row | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Align task-boundary judge evidence redaction with the taskless `HarnessPrivacyGuard.forStorage` policy (PII/custom `RedactionRegistry`) if product wants identical redactor policy; this suite preserves each path's existing injected redactor. | self | Security | fg-166 follow-up | open |
| D2 | Retarget the stacked implementation PR to `master` and reconcile/close fg-166 D2 after PR #652 merges. | self | Process | fg-166 | open |

## Decisions needed from the user

*None.* Both callers inject their existing redactor; bounds and redaction
ordering are unified without changing default-off behavior or the judge contract.

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` Results has a dated, non-placeholder row.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
