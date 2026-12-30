# 01 — Requirement (fg-166)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), status/deferrals (`00`).

## Problem

`WorkTaskHarnessExecutor`/`WorkTaskProcessor` run an orchestrated task through
OpenCode and supervisor verification, then publish/handoff, but do not invoke
the fg-161 completion judge even when `HARNESS_GOAL_JUDGE=true`. Separately,
`WorkIntegrationService.integrate` moves the ticket to `review` and sets
`branch_name`/`integration_head_sha`/`pr_url` directly, bypassing the fg-159
`QaVerificationService.enqueueForTicket` hook used by the taskless review path.
Multi-agent deliveries can therefore skip task-boundary completion evidence
and integrated-head behavioral QA. Both reuse points are default-off/no-op
and must not weaken existing gates.

## Goals / non-goals

- Reuse the fg-161 config, prompt builder/parser, tool-less JUDGE mode and
  runner at the task boundary before staging/publishing/handoff, with task
  objective/acceptance/verification/scope context, bounded redacted prompt,
  same-session follow-up and fail-closed max-round/timeout/parse/closed-session/
  budget behavior.
- Enqueue fg-159 QA for the integrated head SHA and PR/branch context after
  successful integration/review handoff, without blocking or rolling back a
  completed integration on QA failure.
- Preserve default-off behavior, taskless single-agent flow and every existing
  review/merge/autonomy/QA/security gate.
- Non-goals: per-task QA jobs, schema/API/UI changes, new judge models or
  providers, retuning judge/QA policy, or changing fg-40/fg-159/fg-161 planning
  history.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Task execution has a live worker harness/session until verification, so the judge can run and follow up before close/publish. | Judge must fail closed or run after close violating live-session feedback. | `WorkTaskHarnessExecutor` lifecycle and `HarnessPromptRunner` reuse-session tests. |
| A2 | Task context contains the task title/description/write scope/acceptance checks and effective verification commands. | Judge lacks task-specific objective evidence and offers little value. | Backend task context payload plus `WorkTaskGoalJudgeTest` prompt assertions. |
| A3 | Integration has `integrationHeadPrecomputed`, `prUrl` (when review handoff succeeds), `integrationBranch` and `baseBranch` before ticket handoff. | QA cannot be bound to the integrated head/PR and must skip safely. | `WorkIntegrationService` success path and unit tests. |
| A4 | `QaVerificationService.enqueueForTicket` is idempotent, no-ops when the active profile disables QA, and requires review status/head/PR. | Integration must itself guard missing PR/head and isolate errors. | `QaVerificationService` existing tests and new `WorkIntegrationService` tests. |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Task-boundary completion judge: when `HARNESS_GOAL_JUDGE` is enabled, `WorkTaskHarnessExecutor` reuses the fg-161 config/prompt/parser/tool-less judge runner to judge the task completion before staging/publishing/handoff, with bounded redacted delimited task objective/acceptance/verification/scope context. It runs at most configured max rounds on the same live worker session (follow-up on incomplete, then final verification/handoff only on complete); max rounds/timeout/parse failure/closed session/budget breach fail the task without publish/handoff; judge usage is attributed/budgeted (including judge-model price override); judge never edits/pushes/approves; disabled config and taskless flow are unchanged. | Agent tests cover complete -> judge before close/verify/publish/handoff, incomplete same-session follow-up + re-judge, max-round/timeout/parse/closed-session/budget/override failures with no publish/handoff, disabled path unchanged and taskless regression. |
| FR2 | Integration-boundary behavioral QA: after successful integration and review handoff/PR URL resolution, `WorkIntegrationService.integrate` calls `QaVerificationService.enqueueForTicket` for the integrated head SHA with `headSha: integrationHeadPrecomputed`, `prUrl`, `headRef: integrationBranch`, `baseRef: baseBranch`. It is idempotent/no-op when QA is disabled and creates no job when PR URL or head is missing; enqueue errors are isolated, bounded/redacted and audited without blocking or rolling back the completed integration; existing gates stay authoritative. | Backend unit tests cover exact enqueue args, disabled/no-PR no-op, isolated redacted bounded error with audit, and existing integration suites stay green. |
| NFR1 | Security and compatibility: judge is tool-less and bounded, prompts/outputs/errors contain no raw secrets, judge never edits/commits/pushes/approves, QA never approves/merges; default-off and taskless single-agent behavior are unchanged; review/merge/autonomy/QA gates are unchanged; event/evidence payloads are bounded; no API/DB schema change. | Regression tests prove redaction/no-secret leak, default-off/taskless unchanged, bounded detail/evidence, all existing task/review/merge/autonomy/QA suites pass; no migration needed. |

## In scope

- `agent` task executor/processor judge integration and bounded task prompt context.
- `backend` integration-service QA enqueue seam/audit/evidence. 
- Focused agent/backend tests and planning suite/index rows.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None | No route or response shape changes. |
| Database/migrations | None | Reuses `qa_verifications` and existing work tables. |
| Frontend | None | No UI/client changes. |
| Agent/harness | Task executor judge loop, processor no-handoff judge failures, prompt builder optional task context, reusable session turn. | `WorkTaskHarnessExecutor`/`HarnessPromptRunner` tests |
| Backend services | Integration enqueues QA with injected seam and bounded audit event. | `WorkIntegrationService`, `HarnessEventService` known type, `workIntegrationService.test.js` |
| Permissions | None | Existing QA/review/merge permissions unchanged. |
| Jobs / events | Adds known `work.qa_enqueue_failed` audit type; integration payload carries bounded QA summary. | `HarnessEventService` + unit tests |
| Downstream | Reuses fg-161/fg-159 without changing their contracts; fg-40 integration completes then enqueues QA. | Matrix + existing suites |
| Rollback | Disable `HARNESS_GOAL_JUDGE` / QA profile; revert additive code and event-type row; no migration rollback. | `05` not required; no schema |
