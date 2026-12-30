# 01 — Requirement (fg-162)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), status/deferrals (`00`).

## Problem

`fg-47` second-pass review defaults off and already records skips/fallbacks, but
three deferred safety gaps remain: (D6) a different provider family cannot use a
backend-owned credential, so it silently skips instead of resolving the
configured provider; (D7) `SECOND_REVIEW_*` caps are parsed but never enforced
around the runner or stored usage; (D9) security-sensitive findings and cap
exhaustion do not escalate with both evidence sets, so a ticket can advance on
the primary verdict.

## Goals / non-goals

- Resolve configured cross-provider second-pass credentials from the provider
  registry with no secret leakage and clear unavailable reasons.
- Enforce per-pass token/time caps before/around the second pass, record
  `cost_capped`, and never start another provider call after a cap is reached.
- Escalate security-sensitive findings and cap exhaustion with both passes'
  evidence and an explicit reason while preserving disagreement escalation and
  the blocking/fix-loop path.
- Keep `SECOND_REVIEW_MODE=off` and existing taskless/fallback behavior intact.
- Non-goals: third reviewer, per-project overrides, cost dashboards, new schema.

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Cross-provider second-pass credentials (D6): a backend route resolves the configured `SECOND_REVIEW_PROVIDER`/`SECOND_REVIEW_MODEL` from active verified reviewer models scoped to the ticket project, decrypts only for the authenticated reviewer runtime with `no-store`, and the agent uses that credential for a different-provider runner. Unavailable provider/model/credential records a skip with an explicit reason; same-provider model-only keeps the existing primary-credential behavior; secrets never appear in prompts, logs, events or decisions. | Provider service/route/agent tests cover project scope, no-store response, unavailable `SECOND_PROVIDER_UNAVAILABLE` skip detail, credential mapping/redaction and decision payload without keys. |
| FR2 | Per-pass token/time cap enforcement (D7): the second pass checks the duration cap before opening the provider, captures provider token usage from events into the attempt's `tokens_in`/`tokens_out`/`duration_ms`, backend decisions refuse another provider call for a cost-capped failed attempt, and aggregation records `cost_capped` when stored usage exceeds `SECOND_REVIEW_MAX_TOKENS` or `SECOND_REVIEW_MAX_DURATION_MINUTES`. | Processor/worker/service tests cover pre-call duration skip, token capture, completion usage fields, cost-capped decision no-rerun, token/duration aggregate escalation and no extra provider call. |
| FR3 | Security-sensitive and cap-exhaustion escalation (D9): deterministic finding classification and cap reason make the aggregate escalate with explicit reasons; the agent sends bounded, redacted details containing both passes' evidence sets to `/fix/escalate`; the backend records them in phase history and moves the ticket to a human so it does not auto-advance. Existing disagreement escalation and non-security blocking/fix-loop behavior remain intact. | Aggregator/service/worker/route tests cover security keywords, non-security blocking, cap escalation, details forwarding/size limit, escalation reasons/evidence and no auto-approval/fix handoff on escalation. |
| NFR1 | Compatibility and safety: default-off/taskless behavior is unchanged, no migration or new permission is added, existing routes remain additive, secrets are redacted at capture/transport/storage, and review/merge/autonomy gates are not weakened. | Existing review-pass/worker suites stay green; default-off decision/worker tests pass; secret scans/redaction and bounded payload tests pass; planning checks pass. |
| NFR2 | Bounded verification and operability: cap checks and escalation details are bounded (20 findings, 300-char messages, 32 KB request), unavailable usage stays null (not zero), escalation failure leaves the ticket un-finalized for retry, and every requirement maps to a test and matrix row. | Bounded payload tests, null-usage test, failed-escalation retry test and matrix/planning checks pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The provider registry holds project/global active verified reviewer credentials and `ENCRYPTION_KEY` decrypts them on the backend. | Different-provider second pass cannot resolve a credential and must fall back with a recorded reason. | `SecondReviewProviderService` query/tests; existing provider-config route pattern. |
| A2 | OpenCode events expose provider usage via `OpenCodeUsage` for most providers; some providers omit usage. | Token cap cannot be computed for an unreported provider; duration cap still enforces and usage stays null rather than fake zero. | `OpenCodeUsage`, `ReviewHarnessClient` token collector tests; duration path always recorded. |
| A3 | `FixEscalationService` phase-history metadata and pass events are the escalation record; no new notification type/schema is required. | Escalation evidence needs a new table/notification migration. | Existing `ticket_phases.metadata` and `ticket_review_pass_events.detail`; route tests. |

## Change impact

| Area | Impact |
|---|---|
| API | Add `POST /tickets/:id/review/second-pass/provider-config` (reviewer runtime, no-store); optional bounded `details` on `POST /tickets/:id/fix/escalate`; additive decision/aggregate fields; OpenAPI/client regenerated. |
| DB | No migration. Uses existing `ticket_review_attempts.tokens_in/tokens_out/duration_ms`, `ticket_review_pass_events.detail` and `provider_registry_events`. |
| Frontend | Generated API types/client refreshed only; no UI behavior change. |
| Agent | `ReviewHarnessClient` token usage, `ReviewTicketProcessor` cap precheck/usage, `ReviewWorker` provider resolution/caps/escalation, `ApiService` config/escalation calls. |
| Permissions | Existing reviewer runtime + ticket project grant; provider-config requires agent runtime; no new permission. |
| Jobs / events | Pass events record `cost_capped`, `security_sensitive`, `provider_unavailable` detail; provider config read audited without secrets. |
| Downstream | `fg-47` D6/D7/D9 promoted here; `fg-32` fix loop unchanged for non-escalated blocking; `fg-51` trace maps these requirements. |
| Rollback | Revert additive route/agent code; `SECOND_REVIEW_MODE=off` disables the pass; no data migration rollback needed. |
