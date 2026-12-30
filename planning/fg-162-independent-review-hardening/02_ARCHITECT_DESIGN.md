# 02 — Design (fg-162)

> **Owns:** current-state audit, design, data model, contracts, failure modes,
> security, review focus, rollout.
> **Not here:** requirements (`01`), matrix (`03`), status/deferrals (`00`).

## Current state

| Area | Exists | Where | Gap |
|---|---|---|---|
| Second-pass decision/runner | yes | `SecondReviewService`, `SecondReviewPolicy`, `ReviewWorker` | Different provider returns `provider_unavailable` because agent only holds primary key |
| Provider registry | yes | `provider_credentials`/`provider_models`, `ProviderService` | No second-pass resolver scoped by ticket project/reviewer role |
| Attempt usage columns | yes | `ticket_review_attempts.tokens_in/tokens_out/duration_ms` | Agent sends only duration; caps parsed but unused |
| Pass events | yes | `ticket_review_pass_events` | No `cost_capped`/security escalation detail |
| Aggregation/escalation | partial | `ReviewAggregator`, `ReviewWorker`, `/fix/escalate` | Only disagreement escalates; details not carried |
| OpenCode usage parsing | yes | `OpenCodeUsage` | Review client ignores token deltas |

## Design

### D6 Cross-provider credentials

Add `SecondReviewProviderService`: query active `provider_credentials` joined to
verified `provider_models` with `'reviewer' = ANY(pm.roles)` and project scope
(`pc.project_id = t.project_id` or owner-global `pc.owner_id = p.owner_id`),
filtered by normalized configured provider/model. `resolve` returns metadata
only; `decryptConfig` returns `apiKey` only for `SecondReviewService.providerConfig`,
called by `POST /:ticketId/review/second-pass/provider-config` for a completed
primary attempt when `SecondReviewPolicy.resolvePass` says independent. Route is
reviewer-agent-only, `Cache-Control: no-store`, and audits identifiers to
`provider_registry_events` without the key.

Agent `ReviewWorker` production factory: same-provider model-only keeps the
existing primary credential path (`secondProvider`); a different provider calls
`ApiService.getSecondReviewProviderConfig(ticketId, primaryAttemptId)` and maps
the response to `ProviderSettings` (normalized like `AgentApp`: custom base URL
→ `generic`), registers the key with `RedactionRegistry`, and builds the cached
processor with a redactor that includes the second key. Backend 404
`SECOND_PROVIDER_UNAVAILABLE` or config/network failure returns
`SecondPassRunner.unavailable(reason)`; the worker records `skipped` /
`provider_unavailable` with `detail.unavailableReason` and preserves the
existing fallback finalization. Decision/pass events never include `apiKey`.

### D7 Per-pass cap enforcement

`ReviewHarnessClient` collects `OpenCodeUsage.TokenDelta` per source with the
same max-delta rule as `HarnessBudgetTracker`; `usage()` exposes nullable
`tokensIn`/`tokensOut` (`null` when the provider never reported usage).
`ReviewTicketProcessor.Job` gains optional `maxDuration`; after verification and
before opening the harness, elapsed time is checked and an exhausted pass returns
`FAILED` with `cost_capped:duration_cap before provider call` (no provider call).
Completed outcomes carry tokens; `ReviewWorker.publishAndComplete` sends
`tokensIn`/`tokensOut`/`durationMs` to attempt completion.

Backend `SecondReviewService.decide` reads the latest second attempt
`failure_reason`; a failed `cost_capped:*` attempt yields `run:false`,
`reason:'cost_capped'`, `costCapped:true` and a skipped event so no provider call
runs again. `SecondReviewService.aggregate` computes
`SecondReviewPolicy.capExceeded({tokens: tokens_in+tokens_out, durationMs})`
against `SECOND_REVIEW_*`; `ReviewAggregator` receives `capReason` and adds
`cost_capped` to `decision.escalationReasons`. The worker handles a
`cost_capped` decision or pre-call failure by escalating (`second_review_cost_capped`)
with explicit cap detail and finalizing only after escalation succeeds.

### D9 Security-sensitive and cap escalation

`ReviewAggregator.isSecuritySensitiveFinding` is deterministic: explicit
`securitySensitive`/`security_sensitive`, category `security`, or keywords over
message/suggestion/file (security/vulnerability, injection/xss/csrf/ssrf/rce,
auth/permission/access control, secret/credential/password/token, sanitize/
traversal/deserialization, crypto/tls/encrypt/signature). Each aggregate finding
has `securitySensitive`; each evidence entry now carries pass, attemptId,
severity, blocking, file, line, message and suggestion. `decision` adds
`escalationReasons` (`disagreement`, `security_sensitive`, `cost_capped`),
`capReason` and `securitySensitive`; `escalate` is true when any reason exists.

Worker `finalizeReview` maps reasons to `second_review_security_sensitive`,
`second_review_cost_capped` or `second_review_disagreement` and sends bounded,
redacted `details` (`reasons`, attempts, verdicts, caps, up to 20 findings with
both evidence sets) to `ApiService.escalateFix(ticketId, reason, details)`.
`/fix/escalate` accepts an optional plain-object `details` up to 32 KB and passes
it to `FixEscalationService.escalate`, which records it in phase-history
metadata and transitions the ticket to `human_approval` with
`review_state='escalated'`. Failure to escalate does not finalize, so the next
cycle retries. Non-escalated blocking still creates/extends the fg-32 fix
request; advisory mode still suppresses second-pass blocking but does not
suppress security/cap escalation.

## Data model

No migration. Uses existing attempt usage columns, pass-event `detail` JSONB and
provider-registry audit table.

## Contracts

- `POST /tickets/:id/review/second-pass/provider-config` body `{parentAttemptId}`;
  200 `{provider, model, baseUrl, maxTokens, effort, apiKey}` no-store; 404
  `SECOND_PROVIDER_UNAVAILABLE`; 409 non-independent/incomplete primary.
- `POST /tickets/:id/fix/escalate` body adds optional `details` object; 400 for
  non-object or >32 KB.
- Aggregate `decision` adds `escalationReasons`, `capReason`, `securitySensitive`;
  findings add `securitySensitive` and richer evidence entries.
- Second-pass decision adds `costCapped`/`capReason`.

## Failure modes and recovery

| Failure | Impact | Mitigation / recovery |
|---|---|---|
| No matching second provider credential/model | no cross-provider pass | Record `provider_unavailable` detail `SECOND_PROVIDER_UNAVAILABLE`; preserve fallback finalization |
| Provider config network/decrypt error | pass skipped | Record `provider_config_unavailable`; primary path remains |
| Provider omits token usage | token cap unknown | Store null (not zero); duration cap still enforced and recorded |
| Duration cap exhausted before model | no provider call | Fail attempt `cost_capped:duration_cap`, skip event, escalate |
| Cap reached after completion | would otherwise auto-advance | Aggregate escalation `cost_capped`; decision refuses rerun for failed capped attempt |
| Escalation API fails | ticket could stall | Return FAILED without finalized marker; retry escalation, never auto-approve |
| Security finding misclassified | unnecessary human review | Conservative keyword/flag classifier; non-security blocking keeps fix loop |
| Escalation payload too large | 400/record loss | Bound 20 findings, 300-char messages, 32 KB route limit |

## Security considerations

- The second-pass key crosses only the authenticated reviewer-runtime route with
  `no-store`; never in decision/aggregate/event payloads, prompts, logs or phase
  history. `ProviderSettings.toString` redacts; processor and worker redactors
  know the second key; `RedactionRegistry` registers it.
- Escalation details are redacted and bounded before transport; route rejects
  non-object/oversized payloads.
- Provider query requires active credential, verified model, reviewer role and
  project ownership/scope; only the configured provider/model is eligible.
- No new write/merge/approve capability; escalation moves to human approval only.
- Default `SECOND_REVIEW_MODE=off` makes no provider/config call and preserves
  existing gates.

## Review focus and rollout

Reviewers should focus on credential scope/leakage, cap ordering (no provider
call after cap), escalation precedence vs fix loop, and compatibility of exact
decision/evidence contracts. Rollout is default-off; enable `advisory`/`blocking`
as in fg-47; no migration and no frontend behavior change.

## Deferred scope

See `00` → Deferred register.
