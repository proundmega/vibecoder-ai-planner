---
id: "fg-52"
title: "Spec Review, Effort/Risk Scoring, and Policy-Gated Auto-Merge"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
created: "2026-11-10"
updated: "2026-12-30"
pr: 553
branch: "docs/fg-52-done"
depends_on: ["bp-134", "fg-31", "fg-32", "fg-36", "fg-41", "fg-45", "fg-51"]
---

# 00 — Spec Review, Effort/Risk Scoring, and Policy-Gated Auto-Merge (fg-52)

**Delivery scope (2026-12-11).** The first delivery is spec review +
effort/risk/confidence scoring + the `off`/`shadow` tiers. `fg-37` is a **soft**
dependency only and is not in `depends_on`: the core does not need the
evaluation harness. Scoped out of the first delivery and owned by the Deferred
register below: canary rollout and the non-shadow tiers (**D9**),
threshold/required-gate/quota overrides (**D10**; additive deny paths ship in
the first delivery), the independent merge actor (**D16**), dashboards
(**D12**) and estimated-vs-actual calibration (**D2**). The D11 final-diff
re-score merged as a follow-up slice (#555). This suite is in the current
four-suite delivery scope (`fg-31`, `fg-47`, `fg-52`, `fg-139`).

**Operational note.** `AUTONOMY_GLOBAL_KILL_SWITCH` defaults to `true`
(fail closed). Set it to `false` explicitly to allow shadow decisions; the
`autonomy_global_control` row is ORed with the environment value.

> **Owns:** status, ticket map, deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`), file operations (`04`).

**Related code:** `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java`, `backend/src/services/TicketService.js`, `backend/src/services/HarnessRunService.js`, `backend/src/services/GitHubService.js`, `backend/src/api/tickets.js`, `backend/src/services/PermissionService.js`, `frontend/src/views/TicketDetail.vue`, `frontend/src/views/ProjectDetail.vue`

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | planning suite merged before implementation | ☑ |
| Implementation merged | #541 (backend), #546 (passes), #545 (UI); first delivery closed; merge actor deferred to D16; D11 final-diff re-score merged (#555, `757d599c`) | ☑ |
| Slice 1 | policy, assessment, spec-review storage and shadow decision backend merged (#541, `44302c3c`) | ☑ |
| Slice 2 | independent spec-review and estimator passes merged (#546, `87bb837d`) | ☑ |
| Slice 3 | ticket/project autonomy UI panels merged (#545, `b84711df`) | ☑ |
| Slice 4 | final-diff re-score (D11) merged (#555, `757d599c`) | ☑ |

## Why this ticket exists

The current flow treats every ticket as requiring the same human attention. That does not scale: agents can produce many small, well-understood changes while humans remain the bottleneck. At the same time, a single “effort < 30 means merge” rule would be unsafe because effort is not risk. A one-line auth or billing change can be low effort and high impact.

This ticket defines a **tiered autonomy policy**:

1. an agent-authored spec,
2. an independent spec review,
3. a structured effort/risk/confidence assessment,
4. deterministic readiness and merge gates,
5. per-project policy: human-only, auto-approve, shadow auto-merge, or low-risk auto-merge.

The implementer, estimator, reviewer and merger are separate roles. Effort is one input, never the sole authority.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. Status and
deferred scope are owned by this document; `01`–`04` link here.

**Scheduled follow-up:** `planning/fg-139-auto-merge-milestone/` consumes D6,
D7, D9, D13, D15 and D16 (its D14 shadow smoke is already complete); D10
closed via fg-163 (#647, `0a45dd02`); D11 shipped in #555 (`757d599c`); D12
and D2 remain open.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Budget/cost-aware routing and hard stops | fg-38 | Cost | DONE/fg-38-harness-budgets-routing | open |
| D2 | Learned calibration model for estimates vs actuals | fg-37 | Evaluation | fg-52 follow-up | open |
| D3 | Multi-model ensemble estimation | self | Quality | fg-52 follow-up | open |
| D4 | Auto-merge for security-sensitive scopes (auth, billing, migrations, secrets, infra) | self | Security | not planned; must remain human-only | rejected |
| D5 | Cross-project policy inheritance | self | Administration | fg-52 follow-up | open |
| D6 | fg-52 consumption of the fg-36 merge-queue API (fg-36 owns the queue) | fg-36 | Merge | fg-36-merge-lifecycle | open — gated by FR15 |
| D7 | Automatic revert on post-merge failure (fg-36 owns revert; fg-52 consumes it) | fg-36 | Reliability | fg-36-merge-lifecycle | open — gated by FR15 |
| D8 | First-class `ticket_specs` store (this phase uses ticket planning files as the canonical spec) | self | Storage | fg-52 follow-up | open |
| D9 | Canary rollout of `auto_merge_low_risk` plus enabling `auto_approve` beyond the first `off`/`shadow` delivery | self | Rollout | fg-52 follow-up | open — deferred (FR6/FR13; after shadow evidence and D6/D7) |
| D13 | Backend role separation for author/reviewer/estimator/implementer | self | Safety | fg-52 follow-up | open — the agent slice enforces separate contexts; the backend records identities but does not yet reject a shared actor |
| D14 | Live shadow smoke for the model-driven spec passes | self | Testing | fg-52 follow-up | done — live shadow smoke completed in the local disposable pilot on 2026-12-30 (fg-139; evidence in `planning/fg-139-auto-merge-milestone/03_ARCHITECT_IMPLEMENTATION.md`); canary stage/allowlist remain off/empty pending human enablement |
| D15 | Per-ticket failure backoff/rotation for the spec passes | reviewer | Reliability | fg-52 follow-up | open — a ticket whose pass fails every poll consumes the single-call budget and can starve later planning tickets |
| D16 | Independent merge actor (FR9) and merge-only client | self | Merge | fg-52 follow-up / D9 | open — merge only after an `allow` decision; gated by D6/D7 and the D9 rollout |
| D10 | Per-project threshold, required-gate and quota overrides beyond tier selection (additive deny paths shipped) | self | Administration | fg-163 | done — via fg-163 (#647, `0a45dd02`) in `planning/DONE/fg-163-autonomy-policy-overrides/` |
| D11 | Final-diff re-score before merge | self | Quality | fg-52 follow-up | done (#555, `757d599c`) — shadow re-score merged; the reviewer-granted endpoint is for the merge actor slice (D16), which owns the merger role and must call /final-diff |
| D12 | Autonomy metrics/calibration dashboard UI | self | Observability | fg-52 follow-up | open — deferred (FR11/FR12) |

## Important design decisions

1. **Effort is not risk.** Store and evaluate effort and risk/blast-radius separately.
2. **Confidence is required.** A low-confidence estimate cannot authorize autonomy even if the scores are low.
3. **Default off.** A project has no autonomy until an authorized human enables a mode.
4. **Separate roles.** Spec author ≠ spec reviewer ≠ estimator ≠ implementer ≠ merger.
5. **Deterministic gates win.** CI, tests, protected paths, dependency readiness and traceability are hard requirements; model judgement cannot waive them.
6. **Tiers, not a single switch:** human-only, auto-approve, shadow auto-merge, low-risk auto-merge.
7. **Auto-approve and auto-merge are distinct.** Auto-approve can skip a human approval step; auto-merge changes the default branch and needs the strongest gates.
8. **Spec changes invalidate the assessment.** The assessment is bound to a spec revision/hash.
9. **Score the final diff too.** A spec can be low-risk while the implementation is not.
10. **Human override and veto always win.** A human can disable, veto or force review at any time.
11. **Security-sensitive paths are excluded** from auto-merge: auth/permissions, billing, migrations, secrets, deployment/infra, protected paths and dependency changes.
12. **Shadow first.** Record “would auto-merge” decisions without merging, then canary a project before broader rollout.

## Ownership and relationship to fg-30 Phase 3 / fg-36

- **Single owner.** `fg-52` is the sole owner of the autonomy policy engine, effort/risk/confidence assessment, auto-approve and auto-merge decisions. It supersedes and narrows the “policy engine / autonomy modes / auto-merge” part of `fg-30` Phase 3.
- **`fg-30` Phase 3** retains only residual plan-approval/multi-agent integration; `fg-45` owns readiness and `fg-40` owns orchestration. It consumes `fg-52` policy decisions and must not define a second autonomy mode or auto-merge path. Budgets remain owned by `fg-38`.
- **`fg-36`** owns merge mechanics (base branch, conflicts, CI gate, merge queue, rollback). It consumes an `fg-52` `allow` decision and does not define policy; its references have been updated to point at `fg-52`.
- **Runtime permissions are not fg-52.** Tool/command allow/ask/deny, protected-path action approval and sandbox rules remain the `fg-30` harness permission policy and `fg-34` sandbox rules. `fg-52` consumes only merge-time signals.
- **No duplicate implementation.** A later ticket that needs autonomy policy extends `fg-52` rather than adding a parallel engine.

**fg-36 dependency scope:** `fg-36`'s core merge lifecycle (base branch, CI gate, merge queue, rollback path) is a hard dependency. `off` and `shadow` may start once that baseline lands. `auto_approve` and
`auto_merge_low_risk` are deferred to **D9**; `auto_merge_low_risk` also needs
D6 (fg-52 consumes the queue API) and D7 (fg-52 consumes automatic revert).

## Known unknowns

- Initial thresholds for effort, risk and confidence (proposal: effort ≤ 30, risk ≤ 20, confidence ≥ 0.8; all configurable).
- The minimum calibration sample size before enabling low-risk auto-merge.
- Which model/provider diversity is required for the reviewer/merger.

Resolved: ticket planning files are the canonical spec source in this phase; a first-class `ticket_specs` store is deferred to `D8`.

Resolved: `auto_approve` skips only the human **approval** step (the `human_approval` gate); a human still performs the merge. It never skips review or a deterministic gate. The security-sensitive deny list is a fixed platform baseline that projects may extend but never replace.

## Testing checklist

- [x] Spec author and reviewer are separate contexts; reviewer findings are structured.
- [x] Assessment records effort, risk, confidence, signals, missing info, rationale and provenance.
- [x] A spec change invalidates the assessment and blocks auto-approve until re-scored.
- [x] Policy defaults to off and requires an authorized, audited change.
- [x] Each in-scope tier (`off`, `shadow`) behaves as designed; `auto_approve` and `auto_merge_low_risk` stay rejected until D9.
- [x] Deterministic gates override a favourable estimate.
- [x] Security-sensitive paths cannot be auto-merged in any tier, even when a project sets `additional_deny_paths = []`.
- [x] The baseline regression classifies every real auth/permission path (`backend/src/auth.js`, `backend/src/api/routes.js`, `backend/src/middleware/auth.js`, `backend/src/api/permissions.js`, `backend/src/services/PermissionService.js`, `backend/src/validators/auth.js`) as human-only.
- [x] Project deny paths are additive to the fixed platform baseline; a project cannot remove a baseline path.
- [x] Required gates are enforced; auto-merge quotas arrive with the non-shadow tiers (D9/D10).
- [x] Project and global kill switches stop decisions immediately; a project cannot override the global switch.
- [x] Only `super_admin` can change the global control.
- [x] Every policy change is recorded in an append-only audit trail; global changes and hard-deleted projects remain distinguishable.
- [x] A global policy change uses `scope='global'`/null project and a deleted project keeps its `scope='project'` history.
- [x] The database constraint rejects `scope='global'` with a project id and `scope='project'` with a null id or empty name.
- [x] `auto_merge_low_risk` cannot be enabled until the fg-36 queue and automatic-revert baselines (D6/D7) are resolved.
- [x] The estimator runs in a separate reviewer context and the implementer cannot merge; backend actor-separation rejection is D13 and the merge actor is D16.
- [x] Final-diff re-score can downgrade or reject an auto-merge (D11).
- [x] Human veto/override is immediate and audited.
- [x] Shadow mode records would-merge decisions without calling GitHub merge.
- [ ] Rollback/revert path and alerting are tested (fg-36/NFR8; not exercised by fg-52).
- [x] Audit history is immutable and queryable per project/ticket.
- [x] Cost/latency bounds for the extra review/estimate passes are documented.
