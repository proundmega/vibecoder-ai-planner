---
id: "fg-139"
title: "Auto-Merge Milestone: Merge Actor, Canary and Pre-Canary Gates"
status: in_progress
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-14"
updated: "2026-12-30"
pr: 569
branch: "docs/fg-139-implementation-closeout"
depends_on: ["fg-52", "fg-36", "fg-45", "fg-51"]
---

# 00 — Auto-Merge Milestone: Merge Actor, Canary and Pre-Canary Gates (fg-139)

The fg-52 first delivery ships spec review, assessment, the `off`/`shadow`
tiers and the D11 final-diff re-score (#555, `757d599c`)
(`planning/DONE/fg-52-spec-review-auto-merge/`). This suite is the scheduled
follow-up that closes the deferred auto-merge work: the independent merge actor
(**fg-52 D16**), merge-queue and automatic-revert consumption (**D6/D7**), the
`auto_approve` and `auto_merge_low_risk` canary (**D9**), backend merge-path
actor separation (**D13**), the live shadow smoke (**D14**), per-ticket
spec-pass failure backoff (**D15**) and the pre-canary calibration/security
gate (fg-52 FR15/NFR7). The final-diff re-score (**D11**) merged in #555
(`757d599c`) and is consumed here; D10 (threshold/gate/quota overrides), D12
(dashboards) and fg-52 D2 (estimated-vs-actual calibration) stay in the fg-52
register outside this suite.

**Scope boundary.** This suite never changes the platform baseline, never
auto-merges security-sensitive paths (fixed additive human-only baseline), and
keeps `off` as the default. A project cannot override the global kill switch
or the global rollout stage; the stage and allowlist gate only the non-shadow
canary tiers (`auto_approve`, `auto_merge_low_risk`), while `shadow` keeps its
fg-52 rules.

**Dependency note.** `fg-37` is a **soft** dependency only and is not in
`depends_on`: if it is still postponed, the pre-canary calibration summary is
computed from recorded shadow decisions plus a sampled human review window
(FR6). The D14 live shadow smoke was completed on 2026-12-30 in the local
disposable pilot with an enrolled reviewer runtime, a `shadow` project and
platform-wide `shadow_smoke`, `calibration` and `security_review` evidence
(see `03` Results and `05_RUNBOOK.md`). The platform rollout stage and canary
allowlist remain `off`/empty pending a human canary decision.

> **Owns:** status, deferred scope, readiness, decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`).

## Relationship to fg-156 (merged #606)

`fg-156` builds on this suite for deterministic risk-tier templates, multi-project cohort rollout/pause triggers, human audit sampling and outcome/escaped-defect metrics. `fg-139` remains the owner of the merger role, canary stage/allowlist, `autonomy_canary_evidence` gate, daily caps and the D14 live shadow smoke prerequisite; no baseline or canary gate is weakened by `fg-156`. The percentage/cohort rollout slice of `fg-139` D1 is owned and fulfilled by `fg-156`; only multi-tenant scheduling remains under `fg-139` D1.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #556 | ☑ |
| Implementation completed | Slices 1–7 merged (PRs #558, #559, #560, #561, #563, #565, #567) | ☑ |
| Slice 1 | PR #558 | ☑ |
| Slice 2 | PR #561 | ☑ |
| Slice 3 | PR #563 | ☑ |
| Slice 4 (frontend UI) | PR #565 | ☑ |
| Slice 5 (auto-approve hook) | PR #567 | ☑ |
| Slice 6 (agent backoff, D15) | PR #559 | ☑ |
| Slice 7 (merger role/client, FR2) | PR #560 | ☑ |
| D14 live shadow smoke (local pilot) | 03 Results (2026-12-30): reviewer runtime 2 ran spec-review approve + estimator assessment and recorded a shadow `downgraded` decision on ticket 12; platform canary evidence gate `ok = true` | ☑ |
| Verification results | 03 Results row | ☑ |

## Readiness gate (before implementation)

- [x] D11 final-diff endpoint is merged (#555, `757d599c`) and callable by the kill switch-gated merge path.
- [x] Closed role enums: 056 DB constraints and backend validators/services accept `merger` (slice 1, #558); the Java role enum/parser/supervisor/storage policy accepts `merger` (#560).
- [x] `fg-36` merge queue and automatic revert are consumable by backend code (not human-only).
- [x] An enrolled reviewer runtime can run the live shadow smoke (D14) — completed in the local disposable pilot on 2026-12-30 (see `03` Results).
- [x] Requirements `FR*`/`NFR*`, assumptions and change impact are complete in `01`.
- [x] Failure modes and security considerations are complete in `02`.
- [x] Dependent suites are reconciled (fg-52 note; fg-36/fg-45/fg-51 contracts unchanged).
- [x] No implementation starts before the planning PR merges and the human gate approves.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Deferred register (canonical)

Every deliberate omission and follow-up owned by this suite lives here exactly
once. Items inherited from fg-52 stay owned by
`planning/DONE/fg-52-spec-review-auto-merge/00_ARCHITECT_CHECKLIST.md` and are
not duplicated; this suite closes D6, D7, D9, D13, D14, D15 and D16. The `D1`/`D2`
IDs in this register are fg-139-local; inherited items are always written
with their suite prefix (for example **fg-52 D2** calibration; **fg-139 D2** is provider parity).

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Multi-tenant scheduling beyond single-tenant project cohorts (percentage/cohort rollout is owned by fg-156) | self | Rollout | fg-139 follow-up | open — only multi-tenant scheduling remains here; the cohort rollout slice is fulfilled by fg-156 (#606) after the first canary passes its exit criteria |
| D2 | Auto-merge canary parity for providers without a merge API path in scope (GitLab/Forgejo/local/SSH) | self | Providers | fg-139 follow-up | open — Forgejo/Gitea merge support merged via fg-150 (#597, `7f003722`); GitLab and local/SSH remain |
| D3 | Atomic reservation for the per-project daily auto-merge cap (`assertDailyCap` is check-then-enqueue; concurrent requests for one project can briefly overshoot the cap) | self | Backend / Concurrency | fg-139 follow-up | closed — PR #607 adds migration 094 and a per-project advisory-locked quota reservation counted alongside merged decisions while its queue entry is active or merged without a merged decision; queue failures reconcile conservatively and only proven pre-enqueue/terminal failures release the slot; unit + real-PG tests cover concurrent cap overshoot, retries, terminal transitions and release |

## Decisions needed from the user

- **Canary provider scope (non-blocking):** proposed canary on providers whose
  merge API is already wired (GitHub first); GitLab/Forgejo/local parity is fg-139 D2.
- **Canary target project (before canary enablement):** one allowlisted
  project for `auto_approve`, then one for `auto_merge_low_risk`; the human
  gate names it when FR6 evidence is recorded.

## Important design decisions

- The backend accepts the `merger` role (#558) and the Java parser/supervisor
  accepts and declares it (#560); a merger runtime is declared with a model
  tagged `merger`.
- The merger is a distinct runtime role with a narrow credential; it cannot
  edit, push, review, estimate or approve. Adding it widens the closed role
  enum in the 056 DB checks (`agent_node_grants.role`, `provider_models.roles`,
  `agent_runtimes.role`), the backend validators/services and the Java
  role/parser/supervisor/storage policy; a merger runtime still declares a
  model tagged `merger`, so `agent_runtimes.model_id` stays NOT NULL.
- Backend, not the agent, re-checks policy allow, final-diff, actor separation,
  reviewed SHA, queue and kill switches before any merge.
- Rollout of the non-shadow tiers is super-admin controlled in two dimensions:
  a global stage (`off` → `auto_approve` → `low_risk`) and a project allowlist;
  `auto_approve` and `auto_merge_low_risk` require both plus the project's own
  tier. `shadow` keeps its fg-52 rules and is not gated by stage or allowlist.
  Defaults are `off` and empty.
- `auto_approve` skips only the human approval gate; a human still merges.
  `auto_merge_low_risk` uses the merger only after the evidence gate (FR6).
- Every auto-merge goes through the fg-36 merge queue with an expected head
  SHA and uses the existing post-merge verification/revert path.
- No canary tier is enabled until the live shadow smoke, the calibration
  summary and the security review are recorded and current (FR6).

## Completion gate

- [ ] Every `FR*`/`NFR*` requirement is met and traced in `03`.
- [ ] `03` Results has a dated, non-placeholder row with the reviewed SHA.
- [ ] `auto_approve` and `auto_merge_low_risk` remain rejected unless the
  global stage, project allowlist, project tier and FR6 evidence all allow it.
- [ ] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merges, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] fg-52 D6/D7/D9/D13/D14/D15/D16 states are updated when this suite closes
  them (a note, not a rewrite of fg-52 history).

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
