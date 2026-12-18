# 01 — Requirements (fg-151)

## Problem

`MergeService` checks `reviewed_sha` and the provider head, but does not prove
a completed approving review attempt exists for that exact SHA. Review attempts
do not record the reviewer runtime/session or authoritative configured model,
and writer runs (`harness_runs`) are not compared to the reviewer. A PR merged
directly on the provider currently either blocks reconciliation or produces a
generic "already merged" result instead of an explicit external-merge notice.

## Goals and non-goals

**Goals:** enforce a provider-neutral exact-SHA review attestation gate with
configurable policy, server-observed reviewer/session/model identity, and clear
reconciliation of provider-merged PRs with an external-merge notice and audit.

**Non-goals:** blocking direct provider-UI merges via commit status/branch
protection (`00` D1), propagating the OpenCode session ID (`00` D2), provider
review comment publishing (`00` D4), or changing merge checks/queue/traceability
semantics.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Authenticated agent runtimes already have distinct `worker`/`reviewer` roles and a configured `model_id`; same account is allowed. | Need a new session-identity path outside runtime IDs. | `agent_runtimes`, middleware role checks and runtime queries. | open |
| A2 | Writer sessions/models can be derived from `harness_runs` rows for the ticket and head SHA. | Writer comparison must fall back to unavailable/unknown. | `harness_runs` schema and publish flow. | open |
| A3 | Review attempts already store completed primary/second pass rows keyed by `(ticket, reviewed_sha)`. | A separate attestation table is needed. | `ticket_review_attempts`, `ticket_review_pass_events`. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add project review policy (`reviewGateMode` off/warn/enforce default enforce, `reviewRequireDistinctSession` default true, `reviewRequireDistinctModel` default false, `reviewRequireAgentReviewer` default true) with API validation/model support, and persist reviewer identity on review attempts (reviewer runtime/session/kind, authoritative provider/model from runtime config where available; optional sessionId body). | Migration/rollback + project update/validation tests + review-attempt identity tests pass; configured reviewer model overrides body values; no secret in rows. |
| FR2 | Add `ReviewGateService` that evaluates a ticket/head SHA against project policy: completed primary `approve` attempt, agent reviewer, finalization/second-pass not blocked, distinct reviewer session vs writer `harness_runs` identity, optional distinct model, structured evidence/state; expose `reviewGate` through mergeability/checks API. | Service tests cover approved/missing/not-approved/human/legacy, same runtime/session blocked, distinct sessions pass, same-account pass, model checks, finalized/second-pass block, off/warn/enforce, and mergeability response. |
| FR3 | Enforce the review gate in every non-external merge path before provider merge: enforce returns 409 with `details.reason`/gate evidence and no provider call; warn records a warning/allows; off skips; preserve phase/head/trace/checks/queue gates and include review evidence in merge result/audit. | `MergeService`/queue tests cover blocked missing/stale/session/model, warn/off, approved merge, audit payload and existing gate behavior unchanged. |
| FR4 | Reconcile an already provider-merged review as success even when the ticket was not in the normal approval path: skip merge-only authorization/head/checks/attestation gates, detect internal vs external merge (`alreadyMerged`, `externalMerge`), audit observed vs approved head, move ticket to done, and show a persistent UI notice "This was merged externally" (plus review-gate status in the Merge action). | Backend tests cover external/internal merge reconciliation and audit; frontend tests cover external notice persistence, review-gate display, success/error/queued states; typecheck/build pass. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Gate stays provider-neutral and deterministic: no provider-specific branches in core, no reviewer/model merge authority, no secrets/tokens exposed in gate evidence/errors/UI, and all merges remain backend-audited. | Route/service/UI tests + existing provider/merge suites prove capability-neutral behavior and token-free responses. |
| NFR2 | Preserve existing API/DB compatibility where not explicitly changed; migration has rollback and registration; full backend/frontend suites and lint/typecheck pass. | Migration tests, existing suites, full `npm test` backend/frontend, lint/typecheck/build pass. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Project CRUD accepts review policy; review attempt accepts optional `sessionId`; mergeability/checks includes `reviewGate`; merge result gains `externalMerge`. | Controller/validator/route tests |
| Database/migrations | Additive migration 090 + rollback for project policy, review-attempt identity and `external_merge` markers on merge queue/tickets. | Migration tests + apply/rollback |
| Frontend | Merge action shows review gate and persistent external-merge notice; graphs refresh after reconciliation. | Vitest + typecheck/build |
| Agent/harness | No Java change required; runtime identity/model is resolved server-side, optional `sessionId` accepted for future. | Existing agent tests + reviewer identity tests |
| Permissions/auth | Existing human owner/super-admin and reviewer-runtime gates unchanged. | Route tests |
| Background jobs/external calls | Provider review read/merge path now reconciles external merges and audits metadata; no new provider API call. | Merge tests |
| Downstream tickets | Enables provider-side status enforcement (`00` D1) and stricter review policies. | this suite + D1 |
| Rollback | Revert code and run 090 rollback; prior attempts remain readable with null identity columns. | migration rollback |

## Out of scope

- Provider commit-status/branch-protection enforcement, OpenCode session-ID
  propagation, reviewer model allowlist UI, non-GitHub review comment
  publishing and manual waiver workflows (`00` D1–D5).

## Dependencies

- Depends on: `fg-31` (review attempts), `fg-36`/`fg-38` (merge/queue),
  `fg-47` (second pass), `fg-51` (trace gate), `fg-54` (runtime fleet),
  `fg-149`/`fg-150` (live merge/CI drill).
- Blocks: strict automated review enforcement without GitHub PR approvals.
