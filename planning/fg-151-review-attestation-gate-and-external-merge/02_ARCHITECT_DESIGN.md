# 02 — Design (fg-151)

## Current state

- `MergeService.merge` requires `phase=human_approval`, `reviewed_sha`,
  matching provider head, trace gate, checks and optional `expectedHeadSha`,
  but never queries `ticket_review_attempts`; human phase transitions can
  bypass a completed reviewer approval.
- `ticket_review_attempts` (062/082) stores `reviewed_sha`, status, verdict,
  `review_pass`, provider and model, but no reviewer runtime/session/kind
  identity. The attempts route trusts body provider/model; `req.runtime` is
  available for node agents.
- `harness_runs` stores `runtime_id`, `session_id`, `provider`, `model` and
  published `head_sha`, enabling writer identity lookup per current head.
- `MergeabilityService.check` exposes provider state only; `TicketMergeAction`
  notices vanish after refresh to `done`. `MergeService` reconciles
  `review.merged` after approval/head/trace gates, refuses moved heads and
  exposes no `externalMerge` evidence.

## Design

### Policy and reviewer identity (migration 090)
- Project columns: `review_gate_mode` (`off|warn|enforce`, default `enforce`),
  `review_require_distinct_session` (default true),
  `review_require_distinct_model` (default false),
  `review_require_agent_reviewer` (default true), wired through Project model,
  ProjectService, controller and Joi validator. Additive `external_merge`
  booleans on `merge_queue` and `tickets` persist replay/UI notice state.
- `ticket_review_attempts`: add `reviewer_runtime_id` (FK `agent_runtimes`,
  `ON DELETE SET NULL`), `reviewer_session_id`, `reviewer_kind` (`agent|human`).
- `ReviewerIdentityService` resolves the authenticated runtime/human to
  `{kind, runtimeId, sessionId, provider, model}`; a node runtime's configured
  model/provider comes from `agent_runtimes -> provider_models ->
  provider_credentials` (body values are fallback only for legacy callers).
  Optional body `sessionId` is stored; `ReviewAttemptStore` persists identity.
- `off` disables, `warn` reports but allows, `enforce` blocks.

### ReviewGateService
`evaluate(projectId, ticketId, headSha, {settings?})` returns
`{mode, state, required, approved, reason, attemptId, reviewedSha, reviewer,
writer, secondPass}`:
1. Load project policy; use strict defaults when absent.
2. Find the latest completed primary attempt for `(ticket, headSha)`. Expose
   verdict/reason: missing → `review_required`, non-approve → `review_not_approved`.
3. Require `reviewer_kind === 'agent'` when `reviewRequireAgentReviewer`.
   Attempts without reviewer identity fail closed in enforce when identity is
   required (`reviewer_identity_missing`).
4. Check latest finalized pass event / second-pass attempt: finalized reason
   other than `approve` or an unapproved blocking second pass blocks
   (`review_second_pass_blocked`).
5. Distinct session: load writer `harness_runs` for ticket/head SHA (runtime_id,
   session_id, provider, model). Block if reviewer runtime ID equals a writer
   runtime ID, or explicit reviewer session ID equals a writer session ID; if
   writer runs exist and reviewer runtime identity is missing, block
   `reviewer_identity_missing`.
6. Distinct model (only when policy enabled): compare reviewer model to writer
   models; missing models fail closed when writer runs exist
   (`reviewer_model_unverifiable`), same normalized model blocks
   (`reviewer_model_not_distinct`).
7. Provider-neutral: same account passes when sessions differ; evidence has no tokens.

`assertMergeable` throws `ConflictError` 409 with
`details: { reason, reviewGate }` for blocked states. `MergeabilityService.check`
adds `reviewGate` for the provider review head (empty/off-safe when no review)
so API/UI can show status.

### Merge and external-merge reconciliation
- `MergeService` injects `ReviewGateService`. For a non-merged open review,
  after ticket/phase/head/trace/approval checks evaluate the gate before
  provider merge: enforce blocks 409 (no provider call), warn logs/includes
  `reviewGate` warning, off skips; include gate evidence in result/audit.
- For an already provider-merged review (after `ticket`/`review`/`sameReviewUrl`),
  skip phase/head/pin/trace/checks/attestation gates and reconcile as
  `alreadyMerged: true`. `MergeQueueService` also bypasses expected-head/phase/
  human-approval preconditions for merged reviews so the API path reaches
  reconciliation. Detect internal vs external through a persisted merged
  `merge_queue` row (not current in-flight claim); persist `external_merge` on
  the queue row/ticket (cleared on later internal merges), preserve phase history, and audit `externalMerge`,
  `externalMergeDetails`, skipped checks and the reconciliation reason. Use
  `PhaseService.reconcileMerged` (internal transition from any prior phase to
  done, idempotent) instead of the normal phase graph.
- Controller replay returns persisted `externalMerge`; frontend
  `TicketMergeAction` emits result and `TicketDetail` initializes/syncs the
  persistent notice "This was merged externally." from `ticket.externalMerge`,
  adding typed mergeability wrapper and review-gate status/blocked reason.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Missing/stale review attestation | Gate state missing/not approved/head changed | 409 with reason and gate evidence; no provider call | Run reviewer session on exact head |
| Same session writer/reviewer | Reviewer runtime/session equals writer row | 409 `reviewer_session_not_distinct` | Use configured reviewer runtime/session |
| Reviewer model not distinct | Policy enabled and models match/unknown | 409 `reviewer_model_not_distinct`/unverifiable | Reconfigure reviewer runtime model |
| Review finalized blocked / second pass disputed | finalized reason != approve or blocking second verdict | 409 `review_second_pass_blocked` | Resolve fix/second pass |
| Review already merged externally | Provider review `merged=true`, no internal queue record | Reconcile done, `externalMerge=true`, audit + UI note | None; review audit if unexpected |
| Gate evaluation DB failure | Query throws in enforce | Fail closed; transaction rollbacks; no provider call | Retry after DB recovery |
| Legacy attempt without identity | null reviewer_runtime_id/kind in enforce | 409 `reviewer_identity_missing` | Re-run review on new code |

## Security considerations

- No new credentials or secrets are stored; reviewer identity is derived from
  authenticated runtime records and only IDs/model names enter evidence/audit.
- Reviewer model still cannot merge; merge authority remains human/merger route.
- External reconciliation is explicit and audited (observed vs approved head),
  so bypassed gates are visible; provider-side enforcement is deferred (`D1`).
- Gate queries use parameterized SQL and run inside the existing merge
  transaction/lock; DB errors fail closed before provider calls.
- Migration is additive with a complete rollback.

## Review focus

- Exact-head binding and stale-head invalidation; session/model comparison
  correctness and fail-closed behavior; external-merge bypass scope bounded to
  already-merged provider reviews only; UI persistent notice; migration/test
  coverage.

## Rollout

Apply migration 090, run backend/frontend suites and live merge/retest with a
disposable project where missing attestation blocks, a reviewer runtime/session
approval unblocks, and an externally merged PR reconciles with the notice.
Rollback code and run `090_review_attestation_gate_rollback.sql` if needed.
