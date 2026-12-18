# 01 — Requirements (fg-156)

## Problem

`fg-52` records shadow decisions/risk assessments and `fg-139` adds the canary
merger path, evidence gate and global/project keys. But policy tuning is still
coarse: there is no explainable risk-tier template system, no multi-project
cohort rollout with automatic pause criteria, no human audit sampling of
auto-approved/merged work, and no outcome/escaped-defect reporting to support
expanding autonomy safely. A blanket "90% self-approval" target would be unsafe.

## Goals and non-goals

**Goals:** deterministic risk tiers and policy templates, a staged multi-project
cohort rollout with pause triggers built on `fg-139`, a deterministic human
audit-sample/exception queue wired to `fg-153`, and outcome metrics/escaped-defect
reporting for safe policy expansion.

**Non-goals:** learned/adaptive risk scoring (`00` D1), external alerting (`D2`),
automatic sample-veto rollback (`D3`), org-level policy inheritance (`D4`),
statistical calibration modeling (`D5`), bulk sampling actions (`D6`) or
provider-specific risk parity (`D7`). Existing fixed human-only security baseline,
merger authority and merge gates stay owned by `fg-139`/`fg-36`/`fg-151`.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | `fg-139` canary stage/allowlist/evidence and D14 live shadow smoke are implemented and can be extended without changing its baseline. | Rollout activation must wait or be redesigned. | `fg-139` `AutonomyPolicyService`, `CanaryEvidenceService`, `AutoMergeService`, `05_RUNBOOK.md`; D14 pending in `fg-139` 00. | open |
| A2 | Existing assessments (`ticket_assessments`), review attestation (`fg-151`), final-diff re-score, checks, traceability and diff metadata provide deterministic risk inputs; missing evidence can fail closed to human. | New risk inputs or model calls are required. | `AutonomyGateService`, `ReviewGateService`, `RequirementTraceService`, `MergeService`, migrations 084–086/090. | open |
| A3 | `fg-153` Mission Control provides the attention/inbox surface for sampled reviews and exception actions; project/project-admin permissions suffice. | Sample queue needs a dedicated UI or new permissions. | `fg-153` planned portfolio attention/action contracts; `ApprovalsQueue`/`QuestionInbox` patterns. | open |
| A4 | Outcome metrics can be derived from existing `autonomy_decisions`, `harness_events`, `ticket_review_attempts`, `merge_queue`, post-merge verification/rollback and usage rows plus additive audit-sample rows. | New denormalized metric tables/backfill are required. | Existing audit/decision/queue tables and `fg-37`/`fg-41` reporting patterns. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add deterministic risk classification (`low|medium|high|critical`) and explainable policy templates (conservative/standard/high-throughput) using existing assessment/risk/effort/confidence, diff size/paths, tests/checks, review attestation/traceability and fixed deny paths; map allowed action (`off|shadow|auto_approve|auto_merge_low_risk`), sample rate and daily/cost caps; missing/unknown evidence, baseline paths and high/critical results fail closed to human; project selects template + opt-in. | Classifier/policy tests cover every tier boundary/explanation reason, baseline/high-risk/unknown denial, template defaults/overrides denied for baseline, project/admin authorization and default-off behavior. |
| FR2 | Extend staged rollout beyond the first allowlisted project with explicit cohort/percentage or ordered project cohorts, stage/evidence freshness from `fg-139`, and deterministic pause/downgrade triggers (rollback/incident, escaped-defect/override threshold, budget/error rate, evidence expiry, kill switch); super-admin only controls; lowering stage/disable is immediate; activation remains impossible until D14/required evidence is current. | Rollout tests cover cohort/percentage assignment deterministic, stage+evidence+allowlist three-key gating, pause triggers/downgrade, immediate kill/disable, audit of changes, and D14/evidence missing rejection. |
| FR3 | Add deterministic human audit sampling and exception queue: sample auto-approved/auto-merged decisions by configured rate (template/risk/canary, bounded 0..100%, deterministic hash/salt), persist append-only sample rows with status `pending|confirmed|vetoed|expired`, expose permission-scoped sample items in `fg-153` attention feed with evidence packet (risk reasons, review attestation, checks, diff/final-diff, merge SHA, verification); confirm/veto actions require owner/super-admin authorization and a non-empty bounded rationale (missing/oversized is rejected), veto records audit and incident/rollback handoff, no sample action silently changes a non-sampled decision. | Sampling/UI tests cover deterministic selection/reproducibility/statistical bounds, rate bounds, project scoping, evidence packet token-free, confirm/veto authorization/required-rationale validation/audit/rollback handoff, expiry and idempotency. |
| FR4 | Add outcome and escaped-defect metrics: aggregate decisions by project/policy template/risk tier/model over date range (auto_approve/allow/merged/denied/downgraded/human override, auto coverage of eligible low-risk vs all tickets, sample confirm/veto rate, rollback/verification failures, incidents, rework/CI failures post-merge, cost per merged ticket/time-to-approval); expose bounded API/UI for project autonomy panel/Mission Control and canary calibration summary; threshold inputs drive FR2 pause triggers. | Metrics tests with seeded decision/audit/queue/verification/sample fixtures assert each count/rate, date/project/tier filters, authorization, empty state, bounded query/payload and token-free UI. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Fail closed and preserve security baseline: unknown/missing evidence or high/critical/baseline paths never auto-execute; fixed human-only baseline cannot be overridden by templates/projects; `fg-139` evidence/stage/allowlist/kill switches and `fg-151` exact-SHA review attestation remain authoritative; merger actor separation and queues unchanged. | Policy/gate/rollout regression tests: baseline with permissive template still denied; missing evidence/stale D14/expired gate denies; kill switch blocks new/queued work; actor/head/checks unchanged. |
| NFR2 | Auditability/privacy/determinism: policy changes, risk explanations, sample selection and confirm/veto/outcome metrics are append-only/bounded and reproducible; no secrets/prompts/raw model output in packets/logs; project scoping enforced on every read/action. | Audit/sentinel tests across DB/API/UI; hash determinism test; unauthorized project access denied; payload bounds. |
| NFR3 | Compatibility/quality: `off`/`shadow`/`fg-139` canary APIs/defaults and existing merge/review behavior stay compatible; additive migrations with rollback; full backend/frontend suites, lint, typecheck, build and planning checks pass. | Existing autonomy/merge/review suites, migration rollback, full builds/tests. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New policy-template/risk-classification/sample-review/metrics endpoints + typed frontend client; existing autonomy/canary/merge routes unchanged/compatible. | Route/contract tests |
| Database/migrations | Additive audit-sample table, optional template/cohort metadata columns/table with rollback; existing `fg-139` tables unchanged. | Migration/rollback tests |
| Frontend | Risk/template controls, sample review queue in `fg-153` attention UI, project autonomy/portfolio metrics panels; no destructive changes. | Vitest/typecheck/build |
| Agent/harness | No new model/merge authority; reviewer/merger behavior unchanged; existing events/assessment inputs reused; no direct tool/merge grant. | existing agent tests + policy tests |
| Permissions/auth | Project owner/admin selects allowed template/opt-in; super-admin controls rollout/cohorts; sample confirm/veto owner/super-admin; project scoping enforced. | Authorization tests |
| Background jobs/external calls | No new external provider calls; scheduler/tick can compute rollout pause/metrics from stored rows; kill switches immediate. | Service tests |
| Downstream tickets | Uses `fg-153` attention UI, `fg-151` attestation, `fg-139` canary/merger; informs rollout of `fg-154` generated tickets. | 00 D1–D7 |
| Rollback | Set policy/project tier off, global stage off/kill switch, revert code and additive migration rollback; existing human/merge gates remain. | migration rollback + runbook |

## Out of scope

- Adaptive/learned scoring, external alerting, automatic sample-veto rollback,
  org-level policy inheritance, statistical calibration modeling, bulk sample
  actions and provider-specific risk parity (`00` D1–D7); baseline, canary
  evidence/merger remain `fg-139`.

## Dependencies

- Depends on: `fg-139` (canary/evidence/merger; D14 evidence prerequisite for
  activation), `fg-52` (shadow/risk assessment), `fg-37` (evaluation/metrics
  inputs; soft calibration), `fg-151` (review attestation), `fg-153` (attention
  UI/portfolio metrics).
- Blocks: safe multi-project autonomy expansion beyond a single canary.
