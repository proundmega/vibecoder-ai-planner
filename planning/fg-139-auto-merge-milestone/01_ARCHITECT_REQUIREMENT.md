# 01 — Requirements (fg-139)

## Problem

fg-52 ships policy, assessment and shadow decisions, but nothing merges. The
platform can say "this would have merged" and no more: the merge is still a
human action, the queue/revert machinery is human-driven, and backend roles are
not separated on the merge path. Enabling auto-merge without those controls
would let a favourable model opinion merge code directly.

## Goals and non-goals

**Goals:** close the fg-52 auto-merge milestone (D6, D7, D9, D13, D14, D15,
D16) with a distinct merge actor, queue/revert consumption, a final-diff
precondition, staged canary enablement and a mandatory pre-canary evidence
gate.

**Non-goals:** threshold/gate/quota overrides (fg-52 D10), autonomy dashboards
(fg-52 D12), estimated-vs-actual calibration modeling (fg-52 D2),
percentage/cohort rollout beyond the first allowlist (owned by fg-156; multi-tenant scheduling remains fg-139 D1), provider
parity outside the canary provider set (fg-139 D2), and any change to the fixed
human-only security baseline.

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The merger is a dedicated runtime role; the backend rejects a merge when the merger identity equals the ticket's author/implementer, spec reviewer or estimator identity. A missing identity fails closed to human review. | Route/service test: shared identity returns `409 ACTOR_SEPARATION_FAILED` and writes no merge; distinct identities proceed; unrecorded identity downgrades to human. |
| FR2 | The merge-only client can read the decision and request the merge, but cannot edit files, push, approve, review or estimate. Its credential is scoped to the merger role and project grant. | Agent contract test: edit/push/approve/review endpoints denied for the merger; merge request allowed only after an `allow` decision. |
| FR3 | Every auto-merge goes through the fg-36 merge queue with `expectedHeadSha`, and only after the project's merge checks are green. A post-merge verification failure triggers the existing automatic revert, reopens the ticket and records the incident. | Integration test: enqueue → merge → simulated post-merge failure → revert called, ticket reopened, decision/queue/incident rows linked; no direct provider merge call. |
| FR4 | The merger calls the final-diff re-score for the reviewed SHA before merging. `downgraded`, an error, an unresolved diff or a moved head blocks the merge and hands the ticket to a human. | Route/service test: allow final-diff merges; `downgraded`/error/stale SHA returns `409 FINAL_DIFF_BLOCKED`; no queue entry is created. |
| FR5 | The non-shadow tiers (`auto_approve`, `auto_merge_low_risk`) are enabled only when three keys agree: the global rollout stage permits the tier, the project is on the super-admin allowlist, and the project policy sets that tier. `shadow` keeps its fg-52 rules and is not gated by stage or allowlist. Default stage is `off`, the allowlist is empty, and `off` stays the default tier. | Policy/canary test: each missing key rejects `auto_approve`/`auto_merge_low_risk`; all three allow them; default stage/empty allowlist reject both non-shadow tiers while a `shadow` project still records decisions. |
| FR6 | No canary tier is enabled until the live shadow smoke (D14), a calibration summary (shadow would-merge vs human/downgraded outcomes, false positives) and a completed security review are recorded and current for the project or platform. | Gate test: missing, expired or incomplete evidence returns `409 CANARY_EVIDENCE_MISSING`; three current records allow stage advance; security review rows require a human approver. |
| FR7 | A spec pass that fails for a ticket backs off per ticket (bounded exponential or round-robin) so repeated failures cannot consume the single-call budget or starve later planning tickets. | Agent test: repeated failures skip the ticket until the backoff expires, emit a `spec_pass.backoff` event and do not block other tickets in the same poll. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Fail closed: missing, unparseable or partial rollout configuration means `off`/deny; the global kill switch wins over every project setting and no merge happens without an `allow` decision. | Config/policy tests: unset/invalid stage and env kill switch deny; global switch denies even with project tier and allowlist set. |
| NFR2 | Every auto-merge is audited append-only with actor/role/model, decision, reviewed SHA, final-diff result, queue entry, merge commit and revert/incident reference, queryable per project and ticket. | Route/service test asserts each field; SQL assertion that decision/queue/incident rows are linked and no update deletes audit history. |
| NFR3 | The fixed human-only security baseline cannot be removed by a project, a canary tier or the merger; sensitive scopes stay human-only in every stage. | Regression test with `additional_deny_paths = []` on a canary project: baseline paths still downgrade/reject; merge never enqueues. |
| NFR4 | Role separation is enforced server-side from the node/runtime identity; an agent cannot assert a different role, project or grant through headers or env. | Agent-auth test: forged role/grant headers denied; node config is authoritative; merger grant is project-scoped. |
| NFR5 | Cost and merge volume stay bounded: the spec passes keep one model call per poll, and the canary enforces the existing daily auto-merge cap (default policy value). Quota overrides remain fg-52 D10. | Unit test: cap reached blocks further enqueues until the window resets; one-call-per-poll budget unchanged. |
| NFR6 | Rollback and alerting are exercised: a post-merge failure produces a revert and an alert/event, and the kill switch stops queued and future merges immediately. | Integration test: kill switch mid-queue stops processing; failure path emits revert plus alert event. |
| NFR7 | Requirement traceability holds at the reviewed SHA: every `FR*`/`NFR*` maps to code, a test and passing evidence before canary and before merge. | `03` matrix complete; fg-51 trace gate green (or scoped waiver) at the reviewed SHA; no canary enable without it. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The fg-36 merge queue, expected-head check, post-merge verification and automatic revert are consumable backend paths, not only human routes. | FR3 cannot be met without new queue/revert work. | `MergeQueueService.request/processNext`, `PostMergeRollbackService.rollback` and the `/git/*/merge-queue*` routes already exist; integration test confirms. |
| A2 | The D11 final-diff endpoint is merged (#555, `757d599c`) and callable with the merger credential. | FR4 and the canary evidence gate cannot call it. | Merged in #555; contract test confirms the merger-role call. |
| A3 | An enrolled reviewer runtime with a shadow project is available for the live shadow smoke (D14); fg-31's pilot node currently needs re-enrollment. | FR6 cannot produce shadow evidence; canary stays disabled. | Readiness gate; operator re-enrollment. |
| A4 | A `merger` role can be added to the closed role enums without breaking worker/reviewer/planner grants: 056 checks on `agent_node_grants.role`, `provider_models.roles` and `agent_runtimes.role`; backend validators/services (`agentFleet.js`, `providerRegistry.js`, `AgentNodeService`, `ProviderRegistryService`, `ProviderService`); Java `AgentConfig`, `RuntimeConfig.Role`, `StoragePolicy` and `SupervisorMain`. The merger runtime declares a model tagged `merger`, so `agent_runtimes.model_id` stays NOT NULL. | FR1/FR2 need a different scoping mechanism or a nullable model contract. | One additive migration widens the three 056 checks (rollback restores them); validator/service tests and Java role-parser tests accept `merger`. |
| A5 | Canary providers expose a merge API; local/SSH remains branch-only and therefore human-merge only. | Canary scope shrinks to the provider set that supports merges. | Existing provider merge support; see `00` → fg-139 D2. |
| A6 | A calibration summary can be computed from shadow decisions plus a sampled human review while fg-37 stays postponed. | Canary waits for fg-37 or a manual calibration window. | Shadow decisions are recorded by fg-52; sampling method documented in FR6 evidence. |

## Change impact

| Area | Impact |
|---|---|
| API | Extend global control with a rollout stage and a canary allowlist (super-admin); record canary evidence; accept a merger-role credential on the existing merge route; call the final-diff route. OpenAPI and the frontend client regenerate. |
| DB | Additive migration 085 (+ rollback, registered in `apply.js`): widen the three 056 role CHECK constraints (`agent_node_grants.role`, `provider_models.roles`, `agent_runtimes.role`) to include `merger`; add rollout stage on the global control, a canary project allowlist, canary evidence records, and queue/merge links on decisions. `agent_runtimes.model_id` stays NOT NULL. No destructive change; fg-52 tables stay compatible. |
| Frontend | Project policy panel shows stage/allowlist/evidence readiness and the canary opt-in (read-only unless authorized); ticket panel shows the merger actor and merge/revert outcome. No dashboard (fg-52 D12). |
| Agent | New `merger` runtime role and merge-only client; widen `AgentConfig.parseRole`/`RuntimeConfig.Role.fromWire`, add `SupervisorMain` declaration handling and a `StoragePolicy` merger case; `AgentApp` wiring; spec-pass failure backoff. No edit/push capability for the merger. |
| Permissions | `merger` is a new agent role/grant; global stage and allowlist are `super_admin`; project tier/opt-in stays `project_admin`; human veto and kill switch remain immediate. |
| Jobs | Existing merge-queue worker and post-merge verification/revert worker are reused; a daily-cap counter and evidence-expiry check are added. |
| Downstream | fg-36 queue/revert, fg-41 audit/events, fg-45 readiness, fg-51 trace gate, fg-37 (soft). fg-52 D10/D12 and fg-52 D2 remain outside. |
| Rollback | Set the global stage to `off`, clear the allowlist or set the project tier to `off`; project/global kill switch; automatic revert on post-merge failure. |

Out of scope: see `00` → Deferred register.
