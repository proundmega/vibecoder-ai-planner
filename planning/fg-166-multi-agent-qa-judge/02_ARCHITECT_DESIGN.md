# 02 — Design (fg-166)

> **Owns:** current-state audit, chosen design, failure modes, security, risks
> and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), status (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Task execution/judge | Task executor exists; judge only in ticket processor | `agent/.../WorkTaskHarnessExecutor.java`, `WorkTaskProcessor.java`, `HarnessTicketProcessor.java` | Task flow never calls fg-161 judge; task prompt/evidence not supplied. |
| Judge components | Yes | `GoalJudgeConfig`, `GoalJudgePromptBuilder`, `GoalVerdictParser`, `GoalJudgeRunner`, `OpenCodeConfigWriter.Mode.JUDGE` | Prompt has ticket block but no bounded task context; runner needs same-session prompt reuse. |
| Integration/QA handoff | Integration exists; QA enqueue hook missing | `backend/src/services/WorkIntegrationService.js`, `QaVerificationService.js`, `TicketService`/`PhaseService` hooks | Integration writes ticket review fields directly and never enqueues QA. |
| QA service | Yes | `backend/src/services/QaVerificationService.js` | Idempotent `enqueueForTicket(ticketId, options)` already supports `headSha`/`prUrl`/`headRef`/`baseRef` and no-ops when profile disabled. |
| DB / API | Yes, no new schema | `097_qa_verifications.sql`, task/run tables | No migration/API change needed. |

**Key insight:** extend existing agent task executor and backend integrator,
reusing fg-161 and fg-159 contracts and keeping default-off/no-PR no-op paths.

## Design summary

1. **Task judge loop (FR1).** `WorkTaskHarnessExecutor` creates the worker
   session explicitly, runs the initial prompt through `HarnessPromptRunner`
   and, when `effectiveConfig.goalJudge().enabled()`, runs the existing
   `GoalJudgeRunner` against a task-specific `GoalJudgePromptBuilder.Request`
   while the worker harness/session is still live. `GoalJudgePromptBuilder`
   gains an optional bounded, redacted, delimited `taskContext` block (existing
   ticket-level calls keep the 7-arg constructor). The request includes task
   key/role/title/description/scope/acceptance/verification commands in
   `taskContext`, compact acceptance criteria, redacted completion claim,
   bounded tool/command evidence and diff summary. On `complete`, the loop ends
   and the existing close -> supervisor verification -> staging/publish/handoff
   path runs. On `incomplete`, bounded `followUpPrompt` is sent to the same live
   worker session and re-judged up to `maxRounds`; the final verification only
   runs after a complete verdict. Runner failure/timeout/parse/closed session/
   max rounds return `TASK_GOAL_JUDGE_FAILED`/`TASK_GOAL_JUDGE_INCOMPLETE`;
   `WorkTaskProcessor` treats these codes like budget/lease-loss for handoff
   (no publish, no handoff). Judge events feed the existing task budget tracker
   and usage reporting; a model override is priced around the judge turn;
   budget/lease loss closes both worker and judge clients and returns the
   existing budget/lease outcomes. The taskless `HarnessTicketProcessor` flow and
   prompt are untouched.
2. **Integrated QA enqueue (FR2).** `WorkIntegrationService.integrate` persists
   the integrated ticket branch/head/review state and PR URL, then calls an
   injectable `_enqueueBehavioralQa` seam that lazily uses
   `QaVerificationService` unless `qaVerification` is injected or `null`. It
   skips without a valid head/PR URL, calls
   `enqueueForTicket(ticketId, {headSha, prUrl, headRef, baseRef})`, and maps
   null (disabled profile) to `not_enqueued`. Any error is caught, redacted,
   truncated to 300 chars, audited as `work.qa_enqueue_failed` (new known event
   type, existing event schema) and returned as bounded evidence; the
   integration remains completed and the plan graph/audit/result carry the
   bounded `qa` summary. QA never blocks or rolls back integration and existing
   review/merge/autonomy gates are unchanged.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Run task judge after harness close / after verification | Simpler lifecycle | Violates fg-161 live-session follow-up; follow-up edits could bypass verification. | Rejected; judge before close and verify only on complete. |
| Duplicate judge implementation for tasks | Tailored prompt | Duplicates config/parser/tool-less mode/budget handling; drift risk. | Rejected; reuse existing runner and add bounded `taskContext` field. |
| Enqueue QA through ticket status update hook | Existing path reuse | WorkIntegrationService updates ticket with direct SQL and could miss/duplicate hooks; options cannot carry integration head/PR reliably. | Rejected; call idempotent `enqueueForTicket` explicitly with bound context. |
| Fail/rollback integration on QA enqueue error | Stronger QA guarantee | QA is an independent post-integration pass; existing gates stay authoritative and recoverable QA is additive. | Rejected; isolate, audit and keep integration completed. |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Judge incomplete at cap | Worker cannot satisfy missing evidence | `INCOMPLETE` at max rounds | Return `TASK_GOAL_JUDGE_INCOMPLETE`; no verification/publish/handoff; event+decision detail bounded/redacted | Re-run task with clearer scope/checks |
| Judge timeout/session/parse failure | Judge provider hangs, errors, closed session, malformed JSON | `GoalJudgeRunner` `FAILED`/follow-up IOException/parser exception | Fail closed `TASK_GOAL_JUDGE_FAILED`; no publish/handoff; worker and judge closed | Inspect event/error code, retry task |
| Judge spend breach | Token/cost/tool/wall-clock limit or judge model price | Existing `TaskRunMonitor` tracker/breach callback | Close worker and judge clients, return `BUDGET_EXCEEDED`, no publish/handoff | Raise budget or adjust model |
| Secret in task/judge evidence | Ticket/task/tool output contains credential | Redactor in prompt/evidence/errors and event sink | Redact known provider/env secrets + patterns; bound taskContext/detail; sentinel tests | Rotate credential if exposed elsewhere |
| QA enqueue fails | DB/validation/profile race | Caught exception in `_enqueueBehavioralQa` | Integration stays completed; bounded redacted error in evidence and `work.qa_enqueue_failed` audit | Operator fixes QA setup; rerun QA via existing route |
| No PR URL/head or QA disabled | Branch-only/no review URL or no enabled profile | Guard and service null return | Skip/`not_enqueued`; no QA row; existing review path unchanged | Enable profile/publish PR then existing hook/rerun |

## Security considerations

- **Judge boundary:** reuses `OpenCodeConfigWriter.Mode.JUDGE` (all tools
  denied). Judge prompt is explicitly untrusted-delimited, size-capped and
  redacted; judge only returns a verdict, never edits/commits/pushes/approves.
- **Secrets/PII:** task executor redactor includes configured provider key plus
  env tokens and credential patterns; judge prompt, decisions, follow-up failures
  and events preserve redaction; evidence arrays are capped (20 items/500 chars)
  and diff/task context bounded.
- **Integration/QA:** integration only passes bounded head/ref/PR strings to the
  existing project-scoped QA service; QA records stay project/ticket bound;
  audit/evidence error text is redacted/truncated; QA never approves or merges.
- **Default-off / compatibility:** judge only runs with existing opt-in
  `HARNESS_GOAL_JUDGE`; QA only creates rows for enabled profiles, review
  status and a valid PR URL/head; no route/auth/permission/schema changes.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Judge follow-up on closed worker session | Lost feedback or unverified state | Same-session prompt failure fails closed with no verification/publish/handoff; test covers closed transport. |
| Task context large/untrusted | Prompt injection or token blowup | Dedicated delimited block capped at 8k chars, redacted/escaped by existing prompt builder, total prompt cap enforced. |
| QA enqueue changes SQL ordering | Integration tests assume persisted review state | Ticket review/PR update precedes QA enqueue; plan completion persists final bounded evidence; tests updated/added. |
| Duplicate QA enqueue | Multiple rows/cost | Existing per-`(ticket, head_sha)` unique/idempotent service semantics; integration calls once per completion. |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Task judge ordering/fail-closed | Follow-up must be live and verification only after complete | `WorkTaskGoalJudgeTest` sequence/failure assertions |
| Judge redaction/bounds | Task/ticket/tool output is hostile | Secret sentinel test and prompt size caps |
| Integration QA isolation | Must not break completed integration or bypass review | `workIntegrationService.test.js` error/no-PR/disabled tests |
| Default-off/taskless | Existing single-agent and orchestrator flows must stay unchanged | Existing taskless judge/task suites + disabled test |

## Rollout

Deploy backend integration enqueue and agent task judge with
`HARNESS_GOAL_JUDGE` default off and QA profiles default disabled; existing
taskless review paths behave as before. Rollback: disable `HARNESS_GOAL_JUDGE`
and/or QA profiles; revert additive code/event type. No migration rollback.
