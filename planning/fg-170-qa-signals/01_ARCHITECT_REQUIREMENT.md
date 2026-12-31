# 01 — Requirements (fg-170)

## Problem

Behavioral QA (fg-159) needs an explicit bug-fix signal instead of relying only
on title/description keywords, and a bounded retry/quarantine policy for
transient QA errors and timeouts so flaky infrastructure results are handled
auditably without silent passes or unbounded compute.

## Goals and non-goals

**Goals:** add a tri-state ticket bug-fix signal (true/false/absent) with
camelCase/snake_case API compatibility, persistence and agent consumption;
add bounded per-project/profile QA retry backoff and per-ticket/head quarantine
with auditable events, expiry cleanup and terminal failure outcomes.

**Non-goals:** project-wide quarantine, manual quarantine override UI, retry
trend dashboards, automatic bug-fix inference from planning file content, and
any change to required-QA pass authority or QA approval/merge behavior.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Existing tickets/QA jobs can tolerate an absent tri-state signal; `null` must preserve the bounded keyword heuristic. | Existing bug-fix QA behavior would regress or skip base reproduction. | `Ticket`/`QaTicketProcessor` tests for true/false/absent; legacy path unchanged. | open |
| A2 | The repo profile `qa` block remains the single policy source for both backend and agent, and backend/service defaults can normalize legacy rows lacking new fields. | Adding policy keys could break strict agent profile deserialization or old rows. | `validateRepoProfile`, `RepoProfileTest`, `normalizeQaPolicy` tests. | open |
| A3 | QA job rows/migrations can carry retry counters and a per-ticket/head quarantine table without changing the per-ticket/head uniqueness contract. | A new table/columns or state model would be needed. | Migration 102 test, service/retry tests, real-PG schema check. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add an explicit tri-state bug-fix signal on tickets: additive `is_bug_fix BOOLEAN` column, create/update API validator + controller + Ticket model/service support for `isBugFix`/`is_bug_fix` (and `bug_fix` alias), frontend edit control and Ticket API type/payload support. Agent `Ticket` deserializes camelCase/snake_case/alias and `QaTicketProcessor` uses explicit true/false; explicit false must never match title/description keywords, while absent/null falls back to the bounded keyword heuristic. Existing tickets/jobs work unchanged and the signal round-trips through create/update/get, including the project-scoped `POST /projects/:id/tickets` route (schema validation and controller forwarding). | Migration test, validator/controller/service/model round-trip tests, agent `TicketTest` and `QaTicketProcessorTest` cover true/false/absent/alias and legacy fallback. |
| FR2 | Add a bounded QA retry/quarantine policy to the profile `qa` block (`max_retries` 0–2 default 0, `retry_backoff_seconds` 0–3600 default 30, `quarantine_threshold` 0–10 default 3, `quarantine_ttl_minutes` 1–10080 default 60) mirrored/validated in backend and strict agent models and editable in the profile editor. Apply it to QA job lifecycle: retry transient completed `error` verdicts and retryable failed-job error codes with exponential capped backoff and `next_attempt_at`, count consecutive failures, quarantine repeated failures per ticket/head with TTL, reject rerun while quarantined, release expired quarantine with audit/reset, and end exhausted/retried failures in explicit terminal failed outcomes, including when expired leases consume the claim attempts cap (`attempts >= MAX_ATTEMPTS` cannot be requeued into an unclaimable state). Defaults keep automatic retries off; a retry/queued/quarantined/error state never counts as a `PASS` and required-QA gating stays authoritative. | Profile validation/editor/agent tests; QaVerificationService tests cover default behavior, retry scheduling/backoff params, retry cap/terminal failed, quarantine insert/events, rerun blocked, expiry release and gate non-pass; migration rollback test. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Bounds, auditability, compatibility and safety: retry/backoff/counts are hard-bounded (no unbounded loops), migration 102 is additive with rollback, retry/quarantine transitions emit known bounded events without secrets, existing QA-disabled and review/merge/approval flows remain unchanged, generated OpenAPI/client artifacts and planning checks pass. | `qaRetryPolicy`, `qaVerificationService`, `qaSignals`, migration/event tests; `scripts/verify-local.sh`, generated-artifact check and planning checks pass. |

## In scope

- Backend migration/rollback, ticket field/API/validator/model/service/controller,
  QA service retry/quarantine lifecycle/events, profile policy schema.
- Agent strict profile mirror, ticket bug-fix field, QA processor bug-fix
  decision, tests.
- Frontend ticket edit signal, profile QA policy controls, types/tests, and
  planning suite/index rows.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Ticket create/update accept tri-state `isBugFix`/`is_bug_fix`/`bug_fix`; OpenAPI Ticket schema exposes `isBugFix`; QA job responses add retry/quarantine metadata. | Validator/controller/route/contract tests; regenerated OpenAPI/client |
| Database/migrations | Additive migration `102_qa_signals.sql` adds `tickets.is_bug_fix`, QA retry/quarantine columns and `qa_quarantines`; rollback drops only these objects. | Migration test + existing migration suite |
| Frontend | Ticket edit modal exposes tri-state bug-fix select; repo profile editor exposes bounded QA retry/quarantine fields; API types updated. | Vitest component/API tests + typecheck |
| Agent/harness | `Ticket` reads bug-fix signal; `QaTicketProcessor` honors explicit true/false with legacy fallback; strict `RepoProfile.Qa` validates policy fields; `QaJob` accepts retry metadata. | Java unit tests |
| Permissions/auth | Unchanged; ticket edits use existing permissions/project membership, QA agent routes use existing runtime grants. | Existing route/permission suites |
| Background jobs/external calls | QA lifecycle schedules bounded retries/quarantine; claim honors backoff/quarantine and releases expired quarantine opportunistically. | QaVerificationService tests + existing lifecycle suites |
| Downstream tickets | Implements fg-159 D3/D4; no change to review/fix/merge/autonomy gates. | fg-159 deferred register, existing gate suites |
| Rollback | Revert code/docs or run migration 102 rollback; old code ignores extra profile fields only if agent/backend reverted together. | Migration rollback test |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Project-wide quarantine, manual override/UI, released-row purge/trend
  dashboards, and planning-document automatic bug-fix inference (`00` D1–D4).

## Dependencies

- Depends on: `fg-159` (QA lifecycle/profile/UI), `fg-39` (strict repo profile),
  `fg-41` (harness events).
- Blocks: none.
