# 02 — Design (fg-139)

## Current state

- **fg-52 baseline (merged #541/#546/#545, plus D11 #555):**
  `project_autonomy_policies`, `autonomy_global_control`, `autonomy_decisions`,
  `ticket_assessments` and `spec_reviews` exist (migration 084).
  `AUTONOMY_GLOBAL_KILL_SWITCH` is ORed with the global-control row (fail
  closed by default).
- **fg-139 implemented (backend #558/#561/#563/#567, frontend #565/#566, agent
  #559/#560, follow-up #568):** migrations 085/086 add the canary allowlist/evidence/storage and
  the `allow` decision and widen the closed role enums; `AutonomyPolicyService`
  resolves stage/allowlist/evidence/kill-switch keys; `AutonomyGateService`
  records shadow and canary decisions and gates reviewer auto-approval;
  `AutoMergeService` re-checks the canary keys, actor separation, final-diff,
  reviewed SHA and daily cap before feeding the fg-36 merge queue;
  `MergeQueueService` re-checks the kill switch before a provider review read,
  links decision/queue/merge rows and `PostMergeRollbackService` links
  `revert_incident_id`; the canary/evidence routes and autonomy panels are in
  place. The agent has the merger role, merge-only `AutoMergeClient` and
  per-ticket spec-pass backoff.
- **Remaining:** the D14 live shadow smoke and the human-recorded
  calibration/security-review evidence are operational prerequisites for any
  canary tier (FR6); the procedure is in `05_RUNBOOK.md`. `off` remains the
  default and every canary tier remains blocked without current evidence.

## Design

### Roles and actor separation

Add a `merger` runtime role and `(node, project, merger)` grant, widening the
closed role enum everywhere it is enumerated: one additive migration replaces
the three 056 role CHECK constraints (`agent_node_grants.role`,
`provider_models.roles`, `agent_runtimes.role`) to include `merger` (the
rollback restores them); the backend validators/services accept `merger`; and
the Java `RuntimeConfig.Role`/`AgentConfig.parseRole`/`StoragePolicy` plus
`SupervisorMain` declaration handling recognize it. A merger runtime still
declares a provider model tagged `merger` (the supervisor's existing `model`
contract), so `agent_runtimes.model_id` stays NOT NULL and provider-model role
validation stays uniform.

The merger runs in its own session and, where available, a different
model/provider. Its credential/role is restricted server-side to the decision
read and merge request; edit, push, review, estimate and approval endpoints
deny it. The backend reads the authoritative runtime/node identity, never a
header/env assertion (NFR4).

Before any merge the backend loads the ticket's recorded actors (implementer/
author from the harness run, spec reviewer from `spec_reviews`, estimator from
`ticket_assessments`) and compares them with the merger's runtime/agent id.
Equality rejects with `409 ACTOR_SEPARATION_FAILED`; an absent identity is not
assumed safe and downgrades to human (fail closed).

### Staged rollout keys (non-shadow tiers only)

`shadow` keeps the fg-52 rules unchanged: a project with tier `shadow` records
`would_merge`/`downgraded` whenever the global and project kill switches are
off, regardless of the rollout stage or the allowlist. The existing kill switch
(global env OR global row, then project) is checked before tier resolution.

Three keys must agree before a canary tier (`auto_approve` or
`auto_merge_low_risk`) is effective (FR5):

1. **Global stage** on `autonomy_global_control` (`off` → `auto_approve` →
   `low_risk`), super-admin only, default `off`, audited in
   `autonomy_policy_changes` with `scope='global'`.
2. **Project allowlist** (`autonomy_canary_projects`), super-admin only,
   default empty.
3. **Project tier** in `project_autonomy_policies` (existing `project_admin`
   policy PUT).

Effective behavior by project tier:

| Project tier | Effective behavior |
|---|---|
| `off` | human-only |
| `shadow` | existing fg-52 shadow decision path; no stage/allowlist check |
| `auto_approve` | requires allowlist membership and global stage `auto_approve` or `low_risk` |
| `auto_merge_low_risk` | requires allowlist membership and global stage `low_risk` |

`off` stays the deployment default. When a canary tier's keys do not all agree,
a policy write rejects it with `409 CANARY_NOT_ENABLED`, and a decision/merge
request falls back to `off`/human with a `canary_not_enabled` reason — never
silently to `shadow`. `canaryState` exposes the stage, allowlist, evidence
readiness, `keysAllowed` and the effective kill switch (`allowed` is false while
any kill switch is active); the ticket/project UI reads it from
`GET /projects/:projectId/autonomy/canary`.

### Approval, merge and final-diff path

- **`auto_approve`:** after a green reviewer approval and every deterministic
  gate (readiness, traceability, thresholds, required checks), the backend
  transitions the ticket to `human_approval` with an audit actor
  (`auto_approve` decision). A human still performs the merge; review and gates
  are unchanged.
- **Gate decisions:** an allowed `auto_approve` decision records
  `auto_approve`; an allowed `auto_merge_low_risk` decision records `allow`
  (migration 086 adds it to the decision vocabulary) until the queue records
  `merged`. A failed deterministic gate downgrades to `downgraded`; failed
  canary keys record `human` with `canary_not_enabled`. Canary tiers accept
  `review` and `human_approval` phases; the response echoes `reviewedSha`.
- **`auto_merge_low_risk`:** a merger requests
  `POST /git/:ticketId/review/merge`. The backend re-verifies, in order: role
  grant, effective tier/stage/allowlist, kill switches, actor separation,
  `allow` decision, final-diff re-score for the reviewed SHA, daily cap,
  queue/expected-head and green required checks. It then enqueues through
  `MergeQueueService.request` with `expectedHeadSha` and processes through the
  normal queue worker; the provider merge happens only inside
  `MergeService.merge`. Any mismatch returns a 409 and creates no queue entry.
  `AutoMergeService` enforces the recorded implementer/reviewer/estimator
  identities, re-runs the final-diff `allow` decision (distinct error codes:
  `FINAL_DIFF_BLOCKED` for final-diff mismatches, `AUTO_MERGE_BLOCKED` for
  other deterministic gates), links the decision before the queue can process
  it, enforces a per-project daily cap (fail closed; migration 094 reserves slots
  atomically under a per-project quota lock, counting merged decisions plus
  active queue entries, merged entries still missing their merged decision,
  and same-day unlinked in-flight reservations; queue request failures
  reconcile conservatively and only proven pre-enqueue/terminal failures
  release the slot) and records the `merged` decision when the queue completes. Audit links are best-effort after a successful merge.
- **Final-diff:** the merger calls the D11 endpoint with the reviewed SHA
  before the merge request. `downgraded`, error, unresolved diff or moved head
  returns `409 FINAL_DIFF_BLOCKED`; the ticket falls back to human merge and
  the decision records the reason.
- **Queue and revert:** the decision row records `merged`, queue id and merge
  commit when the queue completes. A queued autonomy entry re-checks the
  effective kill switch in the queue worker before reading the provider review
  or calling `MergeService`, and fails with `KILL_SWITCH` when active. If `PostMergeVerificationService` records a
  failure, `PostMergeRollbackService.rollback` is invoked, the ticket reopens
  to human attention, the incident is linked to the autonomy decision
  (`revert_incident_id`) and the rollback notification/audit are emitted
  (NFR2, NFR6).

### Pre-canary evidence gate

A new append-only `autonomy_canary_evidence` table stores records keyed by
project (or `NULL` for platform-wide): `kind` in
`shadow_smoke|calibration|security_review`, status, evidence JSON (decision
counts, would-merge vs human/downgraded, false positives, sampling method,
reviewer/approver), `recorded_by`, timestamps and an expiry. Evidence is a
human-recorded summary posted through the authenticated routes; the reviewer
runtime's live shadow smoke is summarized by the operator. A canary tier
(`auto_approve`/`auto_merge_low_risk`) requires one current record of each
kind; `security_review` requires a `super_admin` approver. Missing, expired or
incomplete evidence returns `409 CANARY_EVIDENCE_MISSING` when enabling a
canary tier or advancing the stage (FR6). The live shadow
smoke (D14) runs a real reviewer runtime against a shadow project and records
its observed decisions as the `shadow_smoke` record.

### Reliability

The spec worker keeps one model call per poll. A per-ticket failure counter
with bounded exponential backoff (and round-robin retry among other tickets)
records `spec_pass.backoff` and skips the ticket until the next attempt, so a
stuck ticket cannot starve later planning tickets (FR7).

### Contracts (indicative; exact shapes at implementation)

- `GET/PUT /api/v1/autonomy/global-control` — add `rolloutStage`
  (`off|auto_approve|low_risk`); super-admin only; audited.
- `GET/PUT /api/v1/autonomy/canary-projects` — super-admin allowlist list/update.
- `GET /api/v1/projects/:projectId/autonomy/canary` — canary readiness
  (stage, allowlist, evidence, kill switch, `keysAllowed`/`allowed`).
- `GET/POST /api/v1/projects/:projectId/autonomy/canary-evidence` — list/record
  human-recorded evidence; `security_review` requires a `super_admin`.
- `POST /api/v1/git/:ticketId/review/merge` — accepts the merger role when the
  effective tier is `auto_merge_low_risk`; human path unchanged.
- `POST /api/v1/tickets/:ticketId/autonomy/final-diff` — D11 merged in #555
  (`757d599c`), consumed by the merger.
- Additive migrations 085 + `085_autonomy_canary_rollback.sql` and 086 +
  `086_autonomy_allow_decision_rollback.sql` (registered in `apply.js`): widen
  the 056 role CHECKs to include `merger`, rollout stage + audit, canary
  allowlist, canary evidence, decision queue/merge links, and the `allow`
  decision value. OpenAPI and frontend client regenerate.

### Rollout

1. Record shadow decisions from the live smoke (D14) and compute the
   calibration summary.
2. Complete and record the security review.
3. Stage `auto_approve` for one allowlisted project; confirm no bypass and
   audit completeness.
4. Stage `low_risk` for one allowlisted project; watch the daily cap, reverts
   and alerts.
5. Only then expand the allowlist (cohort rollout expansion is owned by fg-156; multi-tenant scheduling remains fg-139 D1).

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation/test | Operator action |
|---|---|---|---|---|
| Self-merge | merger identity equals implementer/reviewer/estimator | actor-separation check | 409, no queue entry; tests with shared and missing identities | audit, change merger identity |
| Policy bypass | stale tier, forged role or API bug | backend re-check before enqueue | effective-tier/stage/allowlist check, server-side role grant | kill switch, revert, patch |
| Stale reviewed SHA | branch moves after approval | expected-head/final-diff SHA check | 409 and human fallback | re-review |
| Final-diff mismatch | larger or unexpected diff, sensitive path | final-diff response | 409 `FINAL_DIFF_BLOCKED`, baseline downgrade | human review |
| Post-merge failure | tests/deploy fail on merged commit | post-merge verification | automatic revert, ticket reopen, alert, linked audit | confirm revert, incident review |
| Premature canary | evidence missing/expired | evidence gate | 409 `CANARY_EVIDENCE_MISSING`; expiry check | reset stage to `off` |
| Failing spec ticket starves queue | repeated model/pass failure | failure counter/event | per-ticket backoff and rotation | inspect ticket, clear counter |
| Kill switch mid-queue | operator flips global/project switch | queue worker checks | queue stops, no provider call; test | confirm queue drained/held |

## Security considerations

- **Least privilege:** the merger credential can only request a merge; the
  provider token stays server-side and is never handed to the client. The
  backend performs the provider call.
- **Authoritative identity:** node/runtime grants are server-side; headers and
  env cannot assert the merger role, project or actor (NFR4).
- **Defense in depth:** deterministic gates and the fixed additive human-only
  baseline run before the evidence gate; a model opinion or canary flag cannot
  waive them. Security-sensitive scopes are never auto-merged.
- **Human control:** super-admin owns stage/allowlist and the security-review
  evidence; project tier remains an opt-in inside those bounds; veto and both
  kill switches are immediate and audited.
- **Audit integrity:** append-only decisions, evidence and policy changes;
  actor/role/model, reviewed SHA, final-diff result, queue/merge/revert links
  are queryable per project/ticket (NFR2).
- **Rollback:** every merge has a tested revert path and alert; canary can be
  stopped by stage, allowlist, tier or kill switch.
