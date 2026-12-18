# 02 — Design (fg-156)
## Current state
- `fg-52` supplies `project_autonomy_policies`, assessments, shadow decisions
  and `AutonomyGateService`; `fg-139` supplies the `merger` role, canary
  stage/allowlist, `autonomy_canary_evidence`, daily caps, `AutoMergeService`,
  merge queue/revert hooks and kill switches. Defaults are `off` and empty;
  D14 live shadow smoke and human-recorded calibration/security evidence remain
  prerequisites for non-shadow tiers.
- `fg-151` supplies exact-SHA review attestation; `fg-153` supplies portfolio
  attention/action surfaces. No risk-tier template registry, multi-project
  cohort pause logic, deterministic human sample queue or outcome/escaped-defect
  reporting exists yet.
## Design
### Risk tiers and policy templates
- Add a pure deterministic `AutonomyRiskService.classify(context)` returning
  `{ tier: low|medium|high|critical, reasons: [{code, detail}], eligible,
  allowedAction, sampleRate }` from stored evidence: ticket assessment/risk/
  effort/confidence, diff file/line stats, new dependencies/migrations,
  security/auth/CI/deploy/secrets baseline paths, required checks/CI state,
  review attestation (`fg-151`), traceability snapshot and project template.
  Missing, stale, malformed or conflicting evidence yields `high`/human (fail
  closed); the fixed baseline (migrations/auth/permissions/CI/deploy/secrets/
  agent boundary/autonomy policy files, plus large diff/new deps defaults) is
  always human-only and cannot be relaxed by template or project overrides.
- Static code-owned policy template registry (Conservative, Standard,
  High-Throughput; optional additive `policy_template`/`sample_rate` fields on
  `project_autonomy_policies` with defaults) maps max tier/effort, allowed
  action (`off|shadow|auto_approve|auto_merge_low_risk`), daily cap, sample
  rate (0..100%), and pause thresholds. Templates are advisory configuration
  only: they never replace `fg-139` stage/evidence/allowlist, `fg-52` gates,
  actor separation, checks or merge gates. Expose effective policy/explanation
  via project autonomy routes and `fg-153`; project owner/admin selects
  opt-in, super-admin controls rollout stage/cohorts.
### Staged cohorts and pause triggers
- Extend canary rollout metadata (new additive cohort/assignment records or
  columns, no rewrite of `fg-139` tables) to allow super-admin ordered project
  cohorts or deterministic percentage assignment (hash of project id + rollout
  epoch, bounded), with stage/evidence freshness/D14 checks inherited from
  `fg-139`. Rollout changes are append-only audited and lowering stage/removing
  cohort/pausing is immediate.
- Evaluate pause/downgrade triggers on a bounded periodic service/tick and at
  decision time: rollback/incident in window, sample veto/override or escaped
  defect threshold, post-merge verification failure rate, budget/error rate,
  stale/missing evidence, global/project kill switch. A triggered pause writes
  an audit event, forces effective action to human/`shadow` and sets global/
  cohort/project pause marker; requeue/resume requires super-admin action and
  fresh evidence. No non-shadow action activates before D14/current `fg-139`
  evidence.
### Audit sampling and exception queue
- Add additive `autonomy_sample_reviews` table: `id`, `project_id`, `ticket_id`,
  `decision_id`, `policy_template`, `risk_tier`, `sample_rate_basis`,
  `selection_hash`, `status` (`pending|confirmed|vetoed|expired`), `selected_at`,
  `reviewed_by/at`, `resolution_note`, bounded `evidence JSONB` snapshot
  (reasons/attestation/checks/final-diff/merge SHA — no secrets/prompts), audit
  columns; rollback drops table. Deterministic sampling:
  `hash(decision_id + salt + policy/rate bucket)` threshold per configured rate;
  canary/first cohort may require 100%; rate 0..100 bounded; idempotent per
  decision; expiry TTL configurable. Sample rows are append-only except
  status/resolution transition (single transition guard/audit); no mutation of
  source decision/merge rows.
- Persist samples at decision/merge completion for sampled auto-approved or
  auto-merged tickets; `PortfolioService`/`fg-153` attention feed includes
  pending samples (and recently resolved auto decisions) with project filtering.
  Confirm/veto routes require project owner/super-admin and a non-empty bounded
  rationale (missing/oversized is rejected); veto writes audit event and creates an incident/rollback handoff
  (existing rollback service or incident reference; no silent state rewrite);
  operations are idempotent and conflict-safe. Sample UI reuses `fg-153`
  attention card/evidence packet.
### Outcome metrics and reporting
- Add `AutonomyMetricsService` derived from existing `autonomy_decisions`,
  `harness_events`, review/attempt, merge queue, verification/rollback,
  sample rows and usage tables with bounded date range/project/tier/template
  filters: decisions by outcome, auto-approve/coverage ratio of eligible
  low-risk vs all tickets, human override/approval reduction, sample
  confirmed/veto rate, pre/post-merge verification failure, rollback/incident,
  rework/CI failure after merge, cost per merged ticket and time-to-decision.
  No duplicate mutable source-of-truth tables; optional snapshot table/evidence
  JSON for canary calibration if needed. Endpoints expose project-scoped
  summaries and canary calibration inputs; `fg-153`/project autonomy panel show
  tiles and explanation; threshold evaluation feeds FR2. Metrics queries are
  bounded/indexed and payloads contain counts/reasons only.
## Failure modes and recovery
| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Risky/unknown change auto-approved | Missing/stale evidence or baseline bypass | Classifier fails closed, baseline immutable; template override tests; missing evidence → human | Turn tier/kill switch off; audit reasons; fix classifier |
| Premature cohort activation | D14/evidence/stage/allowlist missing | Three-key + evidence freshness gate inherited; rollout tests reject | Reset stage/cohort/pause; record fresh evidence |
| Autonomy incident/escaped defect | Rollback, verification failure, sample veto, threshold breach | Deterministic pause trigger audit + forced human/shadow; kill switch immediate | Keep paused, investigate, rollback, adjust policy |
| Sampling bias/non-reproducible queue | Wrong/short hash, duplicate rows, rate drift | Deterministic hash+salt, idempotent unique decision, bounded rate tests | Re-run bounded recompute with recorded epoch |
| Sample UI/action leak or unauthorized veto | Cross-project access/token in packet | Project scoping, curated snapshot, no secrets/prompts; route/UI tests | Fix authorization, rotate if leaked, audit |
| Metrics misreport misleading rollout | Missing/duplicate joins, stale window | Fixture-derived metrics, bounded queries, calibration checks, empty-state tests | Pause rollout; recompute summary |
| Migration/registry conflict | Bad template/cohort column/table | Additive fields only, unique constraints, rollback tests; defaults preserve off/shadow | Roll back migration; stay off |
## Security considerations
- Preserve `fg-139` fixed human-only baseline, exact-SHA review attestation (`fg-151`), checks/CI, traceability, actor separation and merge queue: no template or project setting can weaken them. New decisions fail closed on unknown evidence; kill switch/pause wins immediately; non-shadow tiers remain off until current D14/evidence/allowlist/stage.
- Authorization: project owner/admin for template/opt-in, super-admin only for global/cohorts/pause overrides, project-scoped read/confirm/veto with project check; agents/reviewers/mergers cannot approve samples or edit rollout.
- Audit append-only policy/rollout/sample/metrics events with actor, reason, hashes and decision/queue/ticket/SHA links; sample evidence packets/UI omit tokens, prompts, raw logs and model text; bounded payload/date ranges; no new provider credentials.
- Deterministic sampling uses recorded salt/epoch so selection is reproducible and cannot be gamed by ticket names; rate/caps are bounded and configurable only by authorized humans.
## Review focus
- Fail-closed risk classification and immutable baseline/canary keys; rollout
  pause/cohort authorization and D14/evidence gating; sampling determinism/
  authorization/veto handoff; metrics correctness across joins/filters; privacy/
  token-free packets; compatibility with fg-52/fg-139 defaults.
## Rollout
Implement risk service/templates, sampling/metrics and rollout extensions with
all new action gates disabled by default and `fg-139` D14/current evidence
required before any non-shadow stage. Validate with seeded decision/sample/
metric fixtures, rollout pause/kill tests, UI tests, then run a bounded shadow
calibration before requesting canary stage; rollback: set global stage/off,
clear cohorts, pause/kill switch, disable sampling worker, revert code and run
additive migration rollback.
