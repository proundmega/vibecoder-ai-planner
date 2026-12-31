# Harness Roadmap

**Last updated:** 2026-12-30
**Status:** planning index - no production code

This index groups the autonomous coding harness work. It links the execution plans, the review loop, and the cross-cutting hardening tickets.

**Status vocabulary:** `Planned` = docs complete, not started; `Plan merged (#N); implementation pending` = the planning PR merged; `Merged (#N)` = the implementation merged. A planning-only PR is never `Merged`.

## Current delivery scope (2026-12-30)

Deliver **fg-139** (in progress); bugfixes are the only exception. `fg-31`,
`fg-47` and `fg-52` are merged/closed with deferred items in their registers:
`fg-31` D4 closed by fg-157 (merged #616); `fg-47` D6/D7/D9 done via fg-162
(merged #646) and D11 in review via fg-175 (#663, unmerged); `fg-52` D10 done via fg-163 (merged #647). `fg-40` merged
(#645), and fg-156 (merged #606), fg-150 (merged #597), fg-159–fg-162 and the
Jenkins CI follow-ups fg-141–fg-157 are merged.

- **fg-139** (in progress; implementation merged: slices #558, #559, #560, #561, #563, #565, #567; D14 live shadow smoke/evidence completed in local disposable pilot 2026-12-30; canary stage/allowlist still off/empty pending human enablement) — auto-merge milestone: merge actor D16, queue/revert
  D6/D7, canary D9, backend actor separation D13, live shadow smoke D14 and
  spec-pass backoff D15, with the pre-canary calibration/security evidence
  gate. `fg-156` (#606) owns the cohort rollout slice of fg-139 D1.

`fg-37` is merged: agent evaluation harness, planning #572 and slices #573–#579;
deferred D1–D6 remain in its register. It was a soft dependency only for
fg-47/fg-52 calibration and estimated-vs-actual tuning. Postponed otherwise:
`fg-34` (D12/D24–D26), `fg-39` follow-ups, `fg-30` Phases 3–4 and
deferred D-items outside fg-139.

## Suites

| ID | Directory | Status | Focus | Depends on |
|---|---|---|---|---|
| fg-30 | `fg-30-autonomous-coding-harness` | Phase 1 merged (#102); Phase 2 merged (#195); Phases 3-4 planned | OpenCode build harness, human loop, autonomy, hardening | bp-120/bp-121 |
| fg-31 | `fg-31-automatic-review-harness` | Merged (fg-31a-d; #227, #231, #235, #238), cycle wired via fg-138 (#526-#531, `8331217d`), legacy reviewer retired via fg-157 (#616, `a214872c`) | Read-only reviewer harness, structured findings, COMMENT-only GitHub reviews; `ReviewWorker` is the sole reviewer path. D1-D3 deferred (legacy phase filter, `04` spec, dogfood); D4 closed by fg-157; D5 closed by fg-138 | fg-30 Phase 1 + Phase 2, fg-32 |
| fg-32 | `DONE/fg-32-review-feedback-loop` | Done — merged (#104; slice PRs #241-#311); dogfooded 2026-12-01; D18/D19 await fg-31 | Reviewer -> fixer loop, same branch, rounds, escalation | fg-31 |
| fg-33 | `DONE/fg-33-durable-harness-execution` | Merged (#110) | Run/checkpoint/lease model, crash recovery, idempotent publish | fg-30 Phase 1 |
| bt-60 | `DONE/bt-60-durable-harness-e2e-tests` | Done — Phase A #198; Phase B #207; master staging rerun (PR #24); cleanup verified 2026-11-24 (integration-test reset; GTD staging project 2 (outside bt-60) collateral); D15 credential revocation open | Full harness e2e: real backend HTTP + Postgres, node runtime contract, disposable staging run | fg-33 (merged) |
| fg-34 | `fg-34-harness-sandbox` | Slices 1-2 merged (#126, #127); slices 3a-3d merged (#128, #129, #130, #132); D20 merged (#138) | Sandbox isolation, limits, egress, secretless execution, read/grep and guarded edit/write isolation; D13 (real-Docker CI) merged (#140); D14 (freeze-and-verify sweep) merged (#139); D21-D23 merged (#144); D19 merged (#153); D9/D10 merged (#154, #155); D8 deployment wiring merged (#156); D16 opt-in implementation merged (#151); D28 merged (#157); D30 merged (#158); D27 runtime merged (#160) with fg-39 profile plumbing merged (#161); D12, D24, D25, D26 remain; D29 merged (#162) | fg-30 Phase 1 |
| fg-43 | `DONE/fg-43-agent-docker-deployment` | Merged (#197) | One supervisor per host, supervisor container limits; per-child cgroups are D6 | fg-33, fg-54 (fg-34 recommended) |
| fg-44 | `DONE/fg-44-agent-storage-lifecycle` | Merged (#209 foundation, #212 lifecycle) | Runtime-scoped workspaces, cleanup, host recovery | fg-43, fg-33 |
| fg-58 | `DONE/fg-58-supervisor-storage-lifecycle` | Merged (#212) | Supervisor idle/max refresh, inode watermarks, sweep/quarantine, periodic budget, complete storage events | fg-44, fg-43, fg-54 |
| fg-59 | `DONE/fg-59-storage-hardening` | Merged (#217) | Host-mode prune default, runtime-cache/inode budget, pickup marker (shared-runtime skip, D4), legacy budget fallback | fg-44, fg-58 |
| fg-180 | `fg-180-storage-observability` | In review (#670) | Storage observability: host free bytes/inodes + aggregate counters in `storage.*` events (fg-44 D12), bounded read-only Docker image/container/log inventory (fg-59 D1), redaction/backend registration/docs | fg-44, fg-59 |
| fg-45 | `DONE/fg-45-ticket-quality-gates` | Merged (#199) | Definition of Ready, pre-implementation risk review (assumptions, failure modes, security, impact), acceptance criteria, readiness gates on every execution path | fg-30 (fg-31 integration deferred, D2) |
| fg-46 | `fg-46-flow-observability` | In review (#657) | Flow stages, queue age, harness/provider/review metrics, `run_id` correlation | fg-30, fg-31/32, fg-33, fg-36, fg-41, fg-44, fg-45 |
| fg-47 | `DONE/fg-47-independent-review-pass` | Merged (#517, #535, #536, #540, `512fe8aa`; D6/D7/D9 done via fg-162 #646; D11 in review via fg-175 #663, unmerged) | Independent second reviewer: different model/provider/context, read-only, dedupe/triage, blocking policy | fg-31, fg-32, fg-41; fg-37 soft (calibration postponed) |
| fg-48 | `DONE/fg-48-planning-claim-checks` | Merged (#471, `5fef9c05`) | Deterministic `check-claims` script: structured evidence, index labels, matrix coverage, deferred counts, `--strict`/`--json`/`--resolve-remote`, CI wiring | fg-47, fg-31 |
| fg-49 | `DONE/fg-49-planning-placeholder-check` | Merged (#475, `dd5606c1`) | Migrated started suites (`in_progress`/`in_review`/`done`) fail on unresolved `{{...}}`; report suite/file/line/token; planned/deferred/cancelled, fenced/inline examples, Results, `DONE/`, `archived/`, `lightweight/` and legacy suites exempt/reported | fg-48 |
| fg-50 | `DONE/fg-50-planning-template-hygiene` | Merged (#482, #485) | Move completed suites to `DONE/`, `00`–`04` repo/product template drift test (risk sections + lightweight `00`), retired-wording checks for migrated active suites/root templates (legacy reported), index validation, execution-only `04` | fg-48, fg-49 |
| fg-51 | `DONE/fg-51-requirement-traceability` | Merged (#507, `4c8feced`; merge gate #511, `4c8b9f61`) | Requirement → code → test → verification evidence, per-requirement gap report, gate before human approval/merge, scoped waivers; consumed by `fg-32` fix requests and the `fg-36` stale-SHA merge gate | fg-31, fg-32, fg-36, fg-45, fg-48 |
| fg-52 | `DONE/fg-52-spec-review-auto-merge` | Done — first `off`/`shadow` delivery merged (#541, #546, #545); slice 4 D11 final-diff re-score merged (#555, `757d599c`); D10 closed by fg-163 (#647); auto-merge milestone (D9, D16) owned by fg-139 (in progress) | Spec review, effort/risk/confidence scoring, per-project autonomy tiers, deterministic gates and policy-gated auto-approve/auto-merge (single autonomy-policy owner; supersedes fg-30 Phase 3 policy/auto-merge) | bp-134, fg-31, fg-32, fg-36, fg-41, fg-45, fg-51; fg-37 soft (calibration postponed) |
| fg-139 | `fg-139-auto-merge-milestone` | In progress (implementation merged: slices #558, #559, #560, #561, #563, #565, #567; D14 live shadow smoke and platform-wide evidence completed in local disposable pilot 2026-12-30; canary stage/allowlist off/empty pending human enablement) | Auto-merge milestone: merger role/client (D16), fg-36 merge-queue and revert consumption (D6/D7), `auto_approve`/`auto_merge_low_risk` canary stage + allowlist (D9), backend merge-path actor separation (D13), live shadow smoke (D14), spec-pass backoff (D15), pre-canary calibration/security evidence gate | fg-52, fg-36, fg-45, fg-51; fg-37 soft |
| fg-140 | `DONE/fg-140-jenkins-ci-integration` | Merged (#583) | Jenkins CI integration broker (PR #583, `c9d8ae1f`): encrypted project Jenkins config, brokered trigger/status/log routes, signed webhook + reconciliation, exact-SHA merge/autonomy check gate, agent integration without secrets, minimal config UI and runbook; live smoke passed on PR #25 / Jenkins build #7; dashboard/post-merge/other providers deferred | fg-35, fg-36, fg-54, fg-139 |
| fg-141 | `DONE/fg-141-compose-ci-runtime-env` | Merged (#585) | Root Compose CI env wiring for API/manager and manager `ENCRYPTION_KEY` for reconcile decryption | fg-140, fg-145 |
| fg-142 | `DONE/fg-142-review-harness-provider-defaults` | Merged (#587) | Agent Compose review-mode forwarding and OpenCode-only reviewer guard against legacy direct-API failures | fg-31, fg-138, fg-140, fg-145 |
| fg-143 | `DONE/fg-143-free-model-pricing` | Merged (#586) | Additive zero-cost price row for `subq-savant-1.4-free` plus current free-model docs | fg-38, fg-113, fg-140 |
| fg-144 | `DONE/fg-144-publish-branch-metadata` | Merged (#588) | Backfill ticket branch metadata from publish/reconcile evidence | fg-33, fg-140 |
| fg-145 | `DONE/fg-145-fg140-closeout` | Merged (#585) | Close out fg-140 planning/index/evidence after PR #583 merge and live smoke | fg-140 |
| fg-146 | `DONE/fg-146-local-jenkins-refresh` | Merged (#589) | Configurable local-only Jenkins refresh cron automation with lock/duplicate/retry/redaction | fg-140, fg-145 |
| fg-147 | `DONE/fg-147-jenkins-project-onboarding` | Merged (#591) | Jenkinsfile template and idempotent project/job onboarding script/runbook | fg-140, fg-145, fg-141, fg-146, fg-148 |
| fg-148 | `DONE/fg-148-ci-credential-hardening` | Merged (#590) | GitHub App defaults, least-privilege Jenkins service accounts, hygiene check, rotation/cleanup | fg-35, fg-140, fg-145 |
| fg-149 | `DONE/fg-149-ci-failure-fix-drill` | Merged (#592) | Live disposable Jenkins failure/fix drill for gate block, redacted context, fix green and UI/cleanup | fg-140, fg-31, fg-32, fg-36, fg-141, fg-142, fg-143, fg-147 |
| fg-150 | `DONE/fg-150-gitea-merge-and-ticket-merge-action` | Merged (#597) | Forgejo/Gitea provider merge support and ticket human-approval Merge button through the deterministic merge gate | fg-36, fg-57, fg-140, fg-149 |
| fg-151 | `DONE/fg-151-review-attestation-gate-and-external-merge` | Merged (#599) | Exact-SHA review attestation gate with policy/session/model identity and external-merge reconciliation notice | fg-31, fg-36, fg-38, fg-47, fg-51, fg-54, fg-149, fg-150 |
| fg-152 | `DONE/fg-152-planning-matrix-verification` | Merged (#600) | Deterministic allowlisted suite verification-matrix runner and static evidence preflight | fg-48, fg-49, fg-50, fg-51 |
| fg-153 | `DONE/fg-153-portfolio-mission-control` | Merged (#603) | Portfolio Mission Control overview, ranked attention feed and unified per-item action surface | fg-45, fg-51, fg-139, fg-140, fg-151, fg-152 |
| fg-154 | `DONE/fg-154-project-intake-roadmap-decomposition` | Merged (#604) | Bounded idea-to-roadmap proposal generation, draft review and atomic batch ticket creation | fg-38, fg-42, fg-45, fg-51, fg-52, fg-153 |
| fg-155 | `DONE/fg-155-ephemeral-worker-pool-scheduler` | Merged (#605) | Opt-in fair-share scheduler with fresh ephemeral per-project/per-lease workers, isolated workspaces/tokens and reaper cleanup | fg-30, fg-33, fg-38, fg-42, fg-54, fg-59, fg-153 |
| fg-156 | `DONE/fg-156-risk-tiered-autonomy-rollout` | Merged (#606) | Deterministic risk tiers/templates, cohort rollout pause triggers, human audit sampling queue and escaped-defect metrics | fg-139, fg-52, fg-37, fg-151, fg-153 |
| fg-157 | `DONE/fg-157-retire-legacy-reviewer` | Merged (#616) | Retire `REVIEW_HARNESS_MODE`/`REVIEW_LEGACY_SHADOW`, `ReviewMode`, `ReviewProcessor` and unused direct provider clients; prove harness parity and make `ReviewWorker` the sole reviewer path | fg-31, fg-112, fg-113, fg-138, fg-142 |
| fg-158 | `DONE/fg-158-spec-convergence-clarify` | Merged (#641) | Lightweight spec convergence and clarify: opt-in worker clarify questions via the existing question loop, and opt-in read-only reviewer gap classification with source refs/severity; no new templates, model calls or schema changes | fg-31, fg-51, fg-55 |
| fg-159 | `DONE/fg-159-behavioral-qa-verification` | Merged (#643) | Behavioral QA verification pass: opt-in profile QA config, per-head QA job lifecycle, sandboxed agent pass that boots/exercises changed behavior (base-vs-PR for bug fixes), structured verdict/evidence report and UI/fix-loop integration | fg-31, fg-32, fg-34, fg-36, fg-39, fg-41, fg-42, fg-51 |
| fg-170 | `fg-170-qa-signals` | In review (#656) | Structured tri-state ticket bug-fix signal (fg-159 D4) and bounded per-profile QA retry backoff/quarantine lifecycle with audit events, expiry release and authoritative required-pass gating (fg-159 D3) | fg-159, fg-39, fg-41 |
| fg-160 | `DONE/fg-160-stuck-pattern-hardening` | Merged (#640) | Deterministic stuck-pattern hardening: repeated error cycles, ping-pong, monologue and context-window patterns in the existing detector/escalation with zero added model calls | fg-38, fg-55 |
| fg-161 | `DONE/fg-161-evidence-completion-judge` | Merged (#642) | Opt-in evidence-based completion judge: bounded tool-less judge session before harness close/verification, strict verdict/feedback loop on the live worker session and max-round fail-closed, disabled by default | fg-31, fg-37, fg-38, fg-41, fg-51, fg-55, fg-158 |
| fg-162 | `DONE/fg-162-independent-review-hardening` | Merged (#646) | Promote fg-47 D6/D7/D9: backend-owned cross-provider credentials and recorded fallback, per-pass token/time cap enforcement, security/cap escalation with both evidence sets | fg-47, fg-32, fg-41, fg-54 |
| fg-163 | `DONE/fg-163-autonomy-policy-overrides` | Merged (#647) | Bounded per-project autonomy threshold, additive required-gate and quota overrides validated/audited through the existing policy API, enforced by deterministic gates and risk templates, and editable in the project autonomy settings panel; closes fg-52 D10 | fg-52, fg-139, fg-156 |
| fg-178 | `fg-178-eval-hidden-tests` | In review (#671) | Closes fg-37 D4: optional per-task hidden test suites executed only at grading time in an isolated network-disabled sandbox, plus per-line removed-test analysis and bounded grader/report evidence for modified test files | fg-37 |
| fg-176 | `fg-176-user-api-token-lifecycle` | In review (#669) | Close remaining AUTH-2 personal API token lifecycle gaps: owner-only login-JWT rotation with atomic single-winner concurrency and lineage metadata, account settings UI, fail-closed `TOKEN_EXPIRY_MINUTES` validation and typed OpenAPI artifacts; core AUTH-2 tokens already shipped | fg-53 |
| fg-182 | `fg-182-planning-coauthoring` | In review (#668) | Bounded roadmap refinement (fg-154 D1) and AI-assisted planning-document drafting (fg-45 D1) with critique/diff, assumptions/failure-modes validation, redaction, audit, explicit apply/discard and fail-closed disabled/unconfigured behavior; migration 108 additive/rollback; unmerged | fg-154, fg-45, fg-38, fg-42, fg-51 |
| fg-183 | `fg-183-credential-version-history` | In review (#666) | Provider credential version history, metadata-only list, atomic rollback with audit redaction and Model Registry UI; implements fg-54 D12 | fg-54 |
| fg-179 | `fg-179-fleet-health-controls` | In review (#664) | Bounded read-only fleet health/alert API + Agent Fleet panel (fg-54 D13) and operator force-clean-restart with confirmation, idempotency, audit and evidence preservation (fg-33 D10) | fg-33, fg-41, fg-54, fg-38 |
| fg-175 | `fg-175-authorization-api-hardening` | In review (#663) | Enforce project membership on project/ticket reads (owner/member/super_admin, fail closed), gate second-pass decisions on `decision.run` with an explicit skipped shape, and replace the enforce-mode backlog readiness N+1 with a bounded batch projection; addresses fg-45 D4/D9 and fg-47 D11 (close on merge) | fg-45, fg-47 |
| fg-181 | `fg-181-portfolio-attention-state` | In review (#662) | Authenticated bounded SSE attention stream with reconnect/backoff/polling fallback plus per-user read/dismiss state and bounded saved views; closes fg-153 D1/D3 without a second action store | fg-153 |
| fg-168 | `fg-168-credential-hardening` | In review (#661) | Close fg-53 D13 (credential decrypt/list/mutation project membership + ownership scope, agent rejection) and fg-39 D15 (idempotent batched scrub of legacy literal credentials in repo profile/validation rows, ledger/baseline support, counts-only logs) | fg-39, fg-53 |
| fg-171 | `fg-171-quality-trends` | In review (#660) | Implement fg-37 D1 / fg-161 D1 quality trends dashboard: project-scoped read-only aggregation over existing eval/calibration, completion-judge and behavioral QA data, typed view/route/nav with filters and explicit states, redacted payloads; no model calls or migrations; issue-category judge scoring deferred | fg-37, fg-161, fg-159, fg-41 |
| fg-167 | `fg-167-artifact-retention` | In review (#659) | Opt-in per-project artifact retention (bounded days, validation, audit, privacy API/UI) and bounded cleanup worker for expired ticket attachments/files, QA evidence, repo-profile validation outputs, finished eval reports and terminal harness checkpoints; counts-only audit, contained file deletion; implements fg-42 D8 | fg-42, fg-41, fg-44, fg-58 |
| fg-169 | `fg-169-profile-event-audit` | In review (#658) | Audit-grade repo profile events: transactional fail-closed writes, DB append-only trigger/constraints, bounded redacted metadata and configurable bounded retention; closes fg-39 D18 | fg-39 |
| fg-173 | `fg-173-multi-agent-ui` | In review (#654) | Bounded read-and-approve multi-agent operations UI for plans/tasks/handoffs/integration/approvals on ticket and project surfaces plus a bounded approvals read endpoint; default-off and backend gates preserved; closes the read/approve slice of fg-40 D3 | fg-40 |
| fg-172 | `fg-172-eval-hardening` | In review (#655) | Closes fg-37 D6/D5: bounded linear-space Myers large-file eval diff with deterministic fallback, plus Jenkins `Eval Regression Gate` stage with fixed fixtures, safe defaults and bounded/redacted logs | fg-37 |
| fg-164 | `fg-164-autonomy-calibration-dashboard` | In review (#650) | Frontend-only project autonomy calibration/outcome dashboard with bounded date/tier/template/model filters, calibration rates, pending audit-sample summary and sorted top-8 breakdowns over the existing metrics endpoint; closes fg-52 D12 dashboard UI | fg-52, fg-156 |
| fg-166 | `fg-166-multi-agent-qa-judge` | In review (#652) | Reuse fg-161 completion judge at orchestrated task boundaries (default-off task context, live-session follow-up, fail-closed without publish/handoff) and enqueue fg-159 behavioral QA after multi-agent integration without weakening review/merge/autonomy/QA gates | fg-40, fg-159, fg-161 |
| fg-165 | `fg-165-judge-calibration-report` | In review (#651) | Offline completion-judge calibration against labeled samples: bounded strict loader, confusion metrics and false-complete rate, score-threshold sweep/recommendation, bounded missing frequencies, redacted JSON/Markdown reports and offline CLI | fg-37, fg-161 |
| fg-174 | `fg-174-shared-judge-evidence` | In review (#653) | Extract the shared thread-safe, bounded, redact-before-truncate completion-judge evidence collector (fg-166 D2) used by the taskless and task judge paths; fixes the taskless tool-output boundary leak and keeps existing fg-161/fg-166 behavior green | fg-166 |
| bp-137 | `DONE/bp-137-integration-test-sharding` | Merged (#548, `d178a551`) | Shard the Jenkins integration stage across four one-off test containers and databases | bp-110, bp-135, bp-136 |
| fg-35 | `DONE/fg-35-github-app-credentials` | Merged (#143) | GitHub App installation tokens, least privilege | fg-30 Phase 1 |
| fg-36 | `DONE/fg-36-merge-lifecycle` | Merged (#331; base branch, mergeability, update-branch, conflict handoff/fixer, merge gate, DB merge queue, fg-36d1 verification #326 and fg-36d2 rollback); D14 closed by fg-82 (#385); D6 closed by fg-85 (#391); D7 closed by fg-88 (#397); D2 closed by #416; D4 closed by fg-94 (#409); D3 closed by fg-102 (#428, `059f8699`); D8 closed by fg-109 (#444, `351aa510`); D1 closed by fg-137 (#523) and fg-138 (`8331217d`); D13 split; deploy preview done by fg-114 (#456, `09e711e1`), smoke command done by fg-115 (#460, `93cfe2f8`); D12 closed by fg-68 (#343), D15 by fg-69 (#349) and D16 by fg-67 (#338) | Base branch, conflicts, CI gate, merge queue, rollback | fg-31, fg-32 |
| fg-37 | `DONE/fg-37-agent-evaluation-harness` | Merged (#579 implementation; plan #572) | All seven slices delivered (#573–#579): golden task corpus, objective grading, metrics, A/B, reviewer calibration, adversarial cases; deferred D1–D6 in the suite register; D4 in review via fg-178 (#671) | fg-30/31/32, fg-34, fg-38, fg-53, fg-54 |
| fg-38 | `DONE/fg-38-harness-budgets-routing` | Merged (#164) | Live budgets, hard stops, quotas, model routing/fallback | fg-30 Phase 1 |
| fg-39 | `DONE/fg-39-repo-environment-profiles` | Merged (#161, #167, #225, #232, #237) | Slice 1 merged (#161); services/health checks and the Project Settings profile editor merged (#167); slice 3 adds flaky-test retries and test-data hooks (`e2b94f1`, #225); slice 4a adds prebuilt per-stack images and stack-image detection (#232, `8a38cb8`); slice 4b adds per-project dependency caches (`607ebf1`, #237); remaining follow-ups (D1-D4, D11, D15 and D18) are in the suite register | fg-34 |
| fg-40 | `DONE/fg-40-multi-agent-orchestration` | Merged (#645) | Intra-ticket task graphs, one fresh fg-155 lease per task, validated handoffs, conflict serialization, budgets/failure isolation and backend integrator (default off) | fg-30, fg-32, fg-33, fg-34, fg-36, fg-38, fg-41, fg-42, fg-45, fg-51, fg-52, fg-54, fg-139, fg-155, fg-156 |
| fg-41 | `DONE/fg-41-harness-observability` | Merged (#163) | Event stream, traces, replay, dashboards, audit | fg-33 |
| fg-42 | `DONE/fg-42-harness-privacy` | Merged (#166) | Classification, redaction, provider policy, retention | fg-34, fg-41 |
| fg-53 | `DONE/fg-53-agent-enrollment` | Merged (#174, #175) | One-time project-scoped join tokens, enrollment endpoint and short-lived agent access tokens with rotating refresh; first-boot enrollment, 0600 credential store, uniform expiry/revocation, admin mint/list/revoke API and minimal UI; PATs deferred (`00` D1) | none |
| fg-54 | `DONE/fg-54-agent-fleet` | Merged (#179, #184, #190, #191) | Node/grant/runtime/lease identity, credential+model registry with roles, static host supervisor (one Compose stack), replicated manager service; approved clean cut is the default migration, ledgered; generated client refreshed in #190 | fg-53 |
| fg-184 | `fg-184-env-migration-tool` | In review (#673) | Portable env migration/diff tool for server and agent deployment packages (preserve existing values/unknown keys, add active template keys, mask secrets, atomic 0600 write with backup), deploy.sh drift warnings without auto-rewrite, and Compose env-only policy check (documented interpolation; allowlisted fixed constants only) | fg-141, fg-148, fg-54 |
| fg-177 | `fg-177-runtime-credentials` | In review (#665) | Per-runtime `rt_` credentials (fg-54 D2): backend issuance/rotation/revocation with bounded expiry and migration 104; runtime-scoped routes bind to the credential runtime and reject mismatch/cross-project/malformed tokens; opt-in `AGENT_RUNTIME_CREDENTIALS_ENFORCE` rejects node credentials with legacy default; Java supervisor/agent 0600 file storage, refresh/invalidation on stop/revoke/401, child node-credential env scrubbing and fail-closed runtime auth; host-local isolation (D4) and row retention purge (D5) deferred | fg-54, fg-155 |
| fg-55 | `DONE/fg-55-human-question-loop` | Merged (#195) | Question tool → ticket question → notification → human answer → resume; doom-loop escalation/cap; in-app bell and question inbox; run outcome notifications | fg-30 Phase 1, fg-33, fg-41, fg-42, fg-54 |
| fg-56 | `DONE/fg-56-supervisor-health-gate` | Merged (#203) | Backend `/api/health` startup gate before enrollment/declaration/child spawn with bounded timeout/offline opt-out, plus post-start monitoring with bounded backoff that pauses declaration/reconcile while unhealthy | fg-43, fg-54 |
| fg-57 | `DONE/fg-57-git-provider-abstraction` | Merged (#279) | Provider-neutral Git publishing for GitHub, Forgejo/Gitea, GitLab and local/SSH; generic `/git` routes and branch/SHA evidence; real Forgejo smoke passed, real GitLab/live SSH tracked in D22 | fg-35, fg-54 |
| fg-60 | `DONE/fg-60-git-provider-pagination` | Merged (#287) | Bounded Forgejo/Gitea and GitLab branch/review pagination with capped loops and Forgejo page-2 duplicate reuse | fg-57 |
| fg-61 | `DONE/fg-61-forgejo-file-content` | Merged (#290) | Forgejo/Gitea contents read for repo-profile detection with ref default and safe path encoding | fg-57 |
| fg-62 | `DONE/fg-62-git-permission-ui` | Merged (#294) | Owner/super-admin Git settings gate with an explicit notice for other users | fg-57 |
| fg-63 | `DONE/fg-63-webhook-review-state` | Merged (#333) | Signed provider webhooks for review/merge state with per-repo secrets, idempotent deliveries, transactional `pr_state`, a policy-gated fix handoff and `git_review` notifications; D14 adds the bell label/preview/link and D9 records the live Forgejo 9.0.3 handoff smoke; D1–D7 remain deferred; D8 is fg-66 #339 | fg-57, fg-32 |
| fg-64 | `DONE/fg-64-webhook-settings-ui` | Merged (#334, #342) | Owner/super-admin webhook card: receiver state, one-time rotate reveal and copy, capability-gated; the delivery viewer is `fg-65` | fg-63 |
| fg-65 | `DONE/fg-65-webhook-delivery-api` | Merged (#337, #345) | Owner delivery audit: bounded newest-first read with a `BIGSERIAL` cursor and audit fields only, plus the settings viewer (load-more, empty/error, retry); post-merge nits in #351 | fg-63 |
| fg-66 | `DONE/fg-66-webhook-delivery-retention` | Merged (#339) | Bounded webhook delivery retention (90-day default, `0` disables) with capped batches, startup + 6h passes, a `received_at` index and inventory/purge/failure metrics; implements fg-63 D8 and resolves fg-65 D1 | fg-63 |
| fg-70 | `DONE/fg-70-webhook-delivery-filters` | Merged (#355, #357) | Optional outcome/event/ticket filters on the owner delivery audit plus card controls, paging reset, filter-aware empty state and Retry for failed reads; live tail deferred (`D1`) | fg-63, fg-65 |
| fg-71 | `DONE/fg-71-webhook-delivery-live-tail` | Merged (#362) | Opt-in Live toggle over the delivery audit: 10s poll with the active filters, prepend unseen rows, refresh a listed row, stop on toggle off/provider change/unmount; closes `fg-70` D1 | fg-65, fg-70 |
| fg-72 | `DONE/fg-72-webhook-rotation-grace` | Merged (#363) | Previous-secret grace window during webhook rotation: current secret first, previous only before the configured expiry, `0` is an immediate kill switch; migration 075 and real-PG coverage | fg-63 |
| fg-74 | `DONE/fg-74-retention-tuning` | Merged (#366) | Operator-tunable retention cadence/batches (`GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS`, `_BATCH_SIZE`, `_MAX_BATCHES`) with the fg-66 defaults and bounds; closes `fg-66` D4 | fg-66 |
| fg-75 | `DONE/fg-75-retention-cadence-visibility` | Merged (#370) | Startup validation of the three retention tuning vars plus one log line with the effective interval, batch, cap and retention days (including clamped values); closes `fg-74` D1 | fg-74 |
| fg-76 | `DONE/fg-76-retention-health-alerts` | Merged (#371) | Retention health alerts: failure-streak threshold (default 3) and two-interval staleness raise one log/alert gauge each, a success resets them and logs recovery; closes `fg-66` D3 | fg-66, fg-74 |
| fg-110 | `DONE/fg-110-retention-health` | Merged (#445, `4b2dc24f`) | Read-only super-admin retention health endpoint: effective config, inventory, runtime streak/last success/alerts and a derived status; closes the `fg-76` D2 follow-up | fg-76 |
| fg-78 | `DONE/fg-78-webhook-secret-cleanup` | Merged (#375) | Daily cleanup of expired previous webhook secrets, leaving the current secret and live grace windows untouched; closes `fg-72` D4 | fg-72 |
| fg-105 | `DONE/fg-105-secret-cleanup-interval` | Merged (#433, `f668095b`) | Tunable previous-secret cleanup cadence and a cleared-rows counter; closes the `fg-78` observability follow-up | fg-78 |
| fg-79 | `DONE/fg-79-retention-alert-env` | Merged (#380) | Startup validation of the retention alert threshold (default 3), rejecting non-numeric/negative values while runtime clamping stays 1–100; closes `fg-76` D3 | fg-76 |
| fg-99 | `DONE/fg-99-retention-threshold-log` | Merged (#415, `88dff8b7`) | The startup retention cadence line includes the clamped alert threshold; closes the `fg-79` threshold-visibility follow-up | fg-75, fg-79 |
| fg-103 | `DONE/fg-103-structured-cadence-log` | Merged (#429, `7b9a8141`) | The startup cadence log carries structured fields for interval, batch, max batches, retention days and threshold | fg-75, fg-99 |
| fg-80 | `DONE/fg-80-webhook-delivery-offscreen-badge` | Merged (#384, `f2551d64`) | Off-screen live-tail polls keep rows in place and show a bounded “N new deliveries” badge; applying it fetches the newest page and clears the badge; closes `fg-71` D2 | fg-71 |
| fg-100 | `DONE/fg-100-badge-apply-serialized` | Merged (#417, `4c0ab672`) | A badge apply waits for an in-flight poll and polls skip during the apply, so neither can overwrite a newer row | fg-80 |
| fg-81 | `DONE/fg-81-strict-int-env` | Merged (#383) | Strict digit parsing for every integer env var: trailing text, decimals and signs fail startup, digits normalize, whitespace-only uses the default; closes `fg-79` D2 | fg-79 |
| fg-83 | `DONE/fg-83-large-int-env` | Merged (#389) | Textual leading-zero normalization preserves long integer env values exactly; closes the `fg-81` max-safe-integer follow-up | fg-81 |
| fg-86 | `DONE/fg-86-int-env-cap` | Merged (#395, `fb2f50e5`) | Rejects integer env values above `Number.MAX_SAFE_INTEGER` at startup; the boundary is accepted; closes the `fg-83` max-policy follow-up | fg-83 |
| fg-91 | `DONE/fg-91-env-int-bounds` | Merged (#405, `26355709`) | Inclusive per-key integer bounds: documented out-of-range values fail startup instead of clamping; the global safe-integer ceiling stayed as the fallback until fg-106 (#436) retired it | fg-86 |
| fg-101 | `DONE/fg-101-env-int-bounds-rest` | Merged (#422, `5ff71647`) | Bounds the remaining backend ranges (token TTL, merge-verify, merge-queue lease/interval), including the `0`-or-range interval | fg-91 |
| fg-106 | `DONE/fg-106-explicit-int-ranges` | Merged (#436, `39166fc5`) | Every int key has an explicit range; the global safe-integer ceiling is retired with an invariant test | fg-101 |
| fg-67 | `DONE/fg-67-merge-revert-confirmation` | Merged (#338) | Reconcile rollback incidents with the revert PR/MR: merged closes the incident, closed-without-merge reopens it; renumbered from fg-64 in the closeout | fg-36, fg-63 |
| fg-68 | `DONE/fg-68-merge-queue-reconciliation` | Merged (#343) | Confirm an expired merge-queue attempt with the provider: record a merged row, fail an unmerged one, retry a read error | fg-36, fg-67 |
| fg-69 | `DONE/fg-69-verify-sweep-throughput` | Merged (#349) | Drain up to `MERGE_VERIFY_MAX_BATCHES` full verification batches per sweep (default 5, clamped 1–20) | fg-36 |
| fg-73 | `DONE/fg-73-merge-queue-worker` | Merged (#354) | Opt-in merge-queue worker: drain up to 5 queued projects per tick through the normal gate; off by default; renumbered from fg-70; D1 closed by fg-82 (#385) | fg-36 |
| fg-77 | `DONE/fg-77-merge-queue-supersede` | Merged (#372) | Supersede a still-queued merge only for a newer approved head, in one transaction; never cancel an in-flight merge; return the replaced row | fg-36, fg-73 |
| fg-82 | `DONE/fg-82-merge-queue-retry` | Merged (#385) | Bounded retry/backoff for retryable merge failures: attempt cap, `next_attempt_at`, due filters; non-retryable stays terminal | fg-36, fg-73 |
| fg-111 | `DONE/fg-111-retryable-provider-failures` | Merged (#449, `6a8e38cc`) | Shared provider classifier for timeout/rate-limit/5xx failures; closes the `fg-82` D1 follow-up | fg-82 |
| fg-84 | `DONE/fg-84-merge-queue-reconcile-event` | Merged (#390, `3a6a2304`) | One project-scoped `merge_queue.reconciled` event per stale row with the outcome, queue id, provider/PR/head, error code and warning; best-effort emission; closes `fg-68` D2 | fg-68 |
| fg-85 | `DONE/fg-85-branch-update-poll` | Merged (#391) | Poll GitHub’s asynchronous branch-update mergeability a bounded number of times before returning retryable | fg-36 |
| fg-87 | `DONE/fg-87-merge-queue-supersede-event` | Merged (#396, `256894d5`) | One project-scoped `merge_queue.superseded` event per successful supersede with both queue ids/heads, provider/PR and actor; best-effort emission; closes `fg-77` D1 | fg-77 |
| fg-88 | `DONE/fg-88-update-branch-permission` | Merged (#397, `642e075a`) | Verify owner/super-admin-only human branch updates; non-owner 403 and granted-node path unchanged | fg-36 |
| fg-94 | `DONE/fg-94-merge-queue-audit` | Merged (#409, `99df1f21`) | Correlate a queued merge with its `merge_queue` row in `audit.merge`; verify the rollback audit producer | fg-36, fg-41 |
| fg-102 | `DONE/fg-102-merge-rollback-metrics` | Merged (#428, `059f8699`) | Bounded merge/rollback/verification outcome counters and a merge-duration histogram; closes `fg-36` D3 | fg-36, fg-41 |
| fg-89 | `DONE/fg-89-webhook-previous-secret-expiry` | Merged (#399, `21a031fe`) | Webhook read/rotate responses expose the active previous-secret expiry and the settings card labels it; expired values are hidden; closes `fg-72` D3 | fg-72 |
| fg-90 | `DONE/fg-90-expiry-requires-ciphertext` | Merged (#401, `bf1eeaf5`) | Expose the previous-secret expiry only when the stored previous ciphertext is present, matching the receiver for inconsistent rows | fg-89 |
| fg-92 | `DONE/fg-92-typed-webhook-schema` | Merged (#407, `06043886`) | Typed `GitWebhookInfo`/`GitWebhookSecret` OpenAPI schemas so generated clients expose `previousSecretExpiresAt`; closes `fg-89` D2 | fg-89 |
| fg-93 | `DONE/fg-93-decryptable-expiry` | Merged (#408, `380dcc09`) | Hide the previous-secret expiry when the stored ciphertext cannot be decrypted, matching the receiver; closes `fg-90` D1 | fg-90 |
| fg-95 | `DONE/fg-95-current-secret-guard` | Merged (#411, `132ef425`) | Hide the previous-secret expiry unless the current ciphertext is present and decryptable; closes `fg-93` D2 | fg-93 |
| fg-96 | `DONE/fg-96-required-wrapper` | Merged (#412, `d6699377`) | Mark the webhook `success`/`data` wrapper required so generated clients return non-optional data; closes `fg-92` D2 | fg-92 |
| fg-97 | `DONE/fg-97-webhook-reconcile` | Merged (#413, `9e8dcfea`) | Start a project-scoped merge-queue reconcile after an applied merged webhook; closes `fg-68` D4 | fg-68 |
| fg-98 | `DONE/fg-98-generated-api-check` | Merged (#414, `515bd75d`) | Regenerate the OpenAPI spec and client in CI/local verification and fail on drift; closes `fg-92` D1 | fg-92 |
| fg-104 | `DONE/fg-104-secret-usable` | Merged (#431, `f357f7c4`) | Expose `currentSecretUsable` and warn in the card when the stored webhook secret cannot be decrypted; closes `fg-93` D1 / `fg-95` D1 | fg-95 |
| fg-107 | `DONE/fg-107-warning-actions` | Merged (#437, `957b3ab9`) | Make `currentSecretUsable` nullable and add a rotate action to the usability warnings; closes `fg-104` D1/D2 | fg-104 |
| fg-108 | `DONE/fg-108-webhook-self-heal-hardening` | Merged (#439, `62a6334c`) | Scope the self-heal clear to the ciphertext read and tolerate a failed write so the one-time secret is still returned | fg-107 |
| fg-109 | `DONE/fg-109-lockfile-regeneration` | Merged (#444, `351aa510`) | Deterministic supervisor-side `package-lock.json` regeneration after the model; fail closed before verification; closes `fg-36` D8 for npm | fg-36 |
| fg-113 | `DONE/fg-113-opencode-go-responses` | Merged (#448, `be0d4030`) | Use the OpenCode Responses API for OpenCode Go so tool-result calls are accepted; live local-repo harness E2E | — |
| fg-112 | `DONE/fg-112-opencode-v2` | Merged (#452, `8284c30f`) | Opt-in OpenCode V2 mode (`/api/*`, named events, plugin tools), image pin 2.4.5 and live local-repo E2E | fg-113 |
| fg-114 | `DONE/fg-114-post-merge-deploy-preview` | Merged (#456, `09e711e1`) | Opt-in deploy-preview polling after green merge checks; distinct failure/timeout/unsupported outcomes | fg-36 |
| fg-115 | `DONE/fg-115-post-merge-smoke-command` | Merged (#460, `93cfe2f8`) | Project smoke command at the merge commit in the sandbox after the deploy gate; never publish; D1-D3 remain deferred | fg-36, fg-114 |
| fg-116 | `DONE/fg-116-hide-pending-rotate` | Merged (#455, `d9eadc68`) | Hide the warning rotate action while a rotation is pending; the main button keeps the disabled pending state; closes the `fg-107` D1 follow-up | fg-107 |
| fg-117 | `DONE/fg-117-secret-cleanup-batching` | Merged (#457, `0bbb0deb`) | Bounded previous-secret cleanup with batch size/cap env keys and partial-batch/cap stops; closes the `fg-78` D2 follow-up | fg-78 |
| fg-118 | `DONE/fg-118-merge-force-now` | Merged (#461, `74f601a9`) | Human-only force-now endpoint for one queued merge backoff; still runs every merge gate; closes the `fg-82` D3 follow-up | fg-82 |
| fg-119 | `DONE/fg-119-cleanup-cap-log` | Merged (#465, `d6772073`) | Warn once when the bounded webhook-secret cleanup reaches its batch cap; partial drains stay quiet; closes the `fg-117` D1 follow-up | fg-117 |
| fg-120 | `DONE/fg-120-force-now-audit` | Merged (#467, `604ad6d2`) | Best-effort `merge_queue.forced` event with the human actor for a manual force; closes the `fg-118` D1 follow-up; D1/D2 remain deferred | fg-118 |
| fg-121 | `DONE/fg-121-force-rate-limit` | Merged (#470, `3a79b5f9`) | Per-user 10/minute limiter on the manual force route; closes the `fg-118` D2 / `fg-120` D2 follow-up; D1 is done by fg-122 (#473, `c5b5eb94`), D2 remains deferred | fg-118 |
| fg-122 | `DONE/fg-122-force-limit-env` | Merged (#473, `c5b5eb94`) | Env-configurable force limit/window with startup bounds; closes the `fg-121` D1 follow-up; D1/D2 remain deferred | fg-121 |
| fg-123 | `DONE/fg-123-gitlab-deploy-preview` | Merged (#477, `c932bfd6`) | GitLab deployment polling for the post-merge deploy gate; closes the GitLab half of the `fg-114` D1 follow-up; Forgejo and dashboard remain deferred | fg-114 |
| fg-124 | `DONE/fg-124-smoke-profile` | Merged (#481, `d90e999f`) | Apply the active repo profile image/env/caches/services to the smoke sandbox; closes the `fg-115` D3 follow-up; D1/D2/D3 remain deferred | fg-115, fg-39 |
| fg-125 | `DONE/fg-125-merge-queue-ui` | Merged (#484, `f94f0290`) | Project merge-queue panel with a two-step Force-now control; closes the `fg-118` D3 follow-up; D1-D6 remain deferred | fg-118 |
| fg-126 | `DONE/fg-126-force-limit-policy` | Merged (#488, `b8d6d059`) | Merge-queue force-limit policy read route and panel display; closes the `fg-122` D1 and `fg-125` D6 follow-ups; D1-D3 remain deferred | fg-122, fg-125 |
| fg-127 | `DONE/fg-127-queue-status-filter` | Merged (#493, `23219bc3`) | Status filter for the merge-queue panel using the existing list query; closes the `fg-125` D4 follow-up; D1-D3 remain deferred | fg-125 |
| fg-128 | `DONE/fg-128-force-cooldown` | Merged (#495, `40f42c45`) | Live force cooldown countdown and disabled force controls from the 429 Retry-After; closes the `fg-121` D2 / `fg-125` D2 follow-ups; D1-D4 remain deferred | fg-121, fg-125 |
| fg-129 | `DONE/fg-129-cooldown-hardening` | Merged (#499, `cf6c6eaf`) | Guard a post-unmount force 429 and make the cooldown lifecycle tests deterministic (fake timers, restart, cleanup); closes the `fg-128` D4 follow-up; D1-D2 remain deferred | fg-128 |
| fg-130 | `DONE/fg-130-timer-hygiene` | Merged (#501, `6ed4eee2`) | Restore real timers after every cooldown test so a fake clock cannot leak across cases; closes the `fg-129` D2 follow-up; D1 remains deferred | fg-129 |
| fg-131 | `DONE/fg-131-filter-failure` | Merged (#504, `783893fa`) | Revert the status selection to the filter that produced the visible rows when a filtered read fails; closes the `fg-127` D3 follow-up; D1-D2 remain deferred | fg-127 |
| fg-132 | `DONE/fg-132-load-sequence` | Merged (#506, `2f28df0d`) | Ignore superseded merge-queue reads with a request sequence token; closes the `fg-131` D1 follow-up; D1-D2 remain deferred | fg-131 |
| fg-133 | `DONE/fg-133-forced-timeline` | Merged (#509, `17a6c53f`) | Read-only timeline of recent `merge_queue.forced` events in the merge-queue panel; closes the `fg-125` D3 follow-up; D1-D4 remain deferred | fg-120, fg-125 |
| fg-134 | `DONE/fg-134-refresh-timeline` | Merged (#512, `bd31037d`) | Pin the Refresh path of the forced-event timeline with an explicit test; closes the `fg-133` D4 follow-up; D1 remains deferred | fg-133 |
| fg-135 | `DONE/fg-135-project-switch` | Merged (#514, `817333ef`) | Reload the merge-queue panel on a route project switch and ignore late reads/force results; closes the `fg-125` D5 follow-up; D1-D3 remain deferred | fg-125 |
| fg-136 | `DONE/fg-136-force-notice-guard` | Merged (#520, `de717bea`) | Re-check the project after the force reloads before writing the notice/error; closes the `fg-135` D3 follow-up; D1 remains deferred | fg-135 |
| fg-137 | `DONE/fg-137-review-mergeability` | Merged (#523, `5d154acf`) | Reviewer mergeability gate (conflict/draft/unknown skip before verification); closes the `fg-36` D1 follow-up; the wired loop supplies the state via fg-138 (#528); D1 closed, D2 remains deferred | fg-31, fg-36 |
| fg-138 | `DONE/fg-138-reviewer-cycle-wiring` | Merged (#526-#531, `8331217d`) | Wire the fg-31 reviewer into the agent cycle: phase-filtered queue, phase reconcile, atomic attempt routes, `REVIEW_HARNESS_MODE` selection, publish and phase decisions; closes `fg-31` D5 and `fg-137` D1; D8 closed by #534 (`9b47baec`); D1-D7 deferred | fg-31, fg-32, fg-36, fg-137 |

fg-55 implements fg-30 Phase 2 (human loop); Phases 3-4 (autonomy, hardening)
remain unticketed. The cross-cutting tickets above fill the gaps that were not
specified there.

## Recommended order

> **Pilot focus (2026-11-22):** the canonical order, states and exit criteria
> live in `PENDING.txt` → **Current focus**. The phase list below is the
> long-term roadmap; where it differs from the pilot order, `PENDING.txt` wins.

### Phase A - Reliability and security foundations
1. **fg-33** durable execution and recovery (validation: **bt-60**; fg-33 slices 1-3 merged, Phase A merged #198, Phase B drills merged #207, staging rerun on master PR #24)
2. **fg-34** sandbox and supply-chain security
3. **fg-43** Docker agent host sizing and deployment (merged #197; follow-ups fg-43-D1/D6/D7)
4. **fg-44** storage lifecycle (foundation PR #209, supervisor lifecycle `fg-58` PR #212) — merged
5. **fg-35** GitHub App credentials
- **fg-57** Git provider abstraction and self-hosted Git (merged #279; real Forgejo smoke passed; D22 tracks real GitLab and live SSH)
- **fg-60** Git provider pagination (merged #287)

### Phase A2 - Human loop
5b. **fg-55** question tool, notifications and doom-loop escalation (merged #195; prerequisite for fg-31)

### Phase B - Review loop
6. **fg-31** reviewer harness (components merged; cycle wired via fg-138; legacy reviewer retired via fg-157 #616; D1-D3 deferred)
7. **fg-32** review feedback loop (merged #104; slice PRs #241-#311; dogfooded 2026-12-01)
8. **fg-36** merge lifecycle and conflict handling

### Review-quality follow-ups (after fg-31/fg-32)
- **fg-47** independent second reviewer (different model family/provider; advisory first; merged #517/#535/#536/#540; D6/D7/D9 done via fg-162 #646; D11 in review via fg-175 #663, unmerged)
- **fg-48** deterministic `check-claims` script for structured evidence and index labels (merged #471, `5fef9c05`)
- **fg-49** planning placeholder check (migrated started suites fail on unresolved `{{...}}`; planned/deferred/cancelled, fenced/inline examples, Results, `DONE/`, `archived/`, `lightweight/` and legacy suites exempt/reported)
- **fg-50** planning template hygiene (move completed suites to `DONE/`, `00`–`04` two-way template drift test, retired-wording checks for migrated active suites/root templates, index validation, execution-only `04`; merged #482, #485)
- **fg-51** requirement traceability (every `FR*`/`NFR*` maps to code, a test and passing verification at the reviewed SHA; gap report gates human approval/merge; scoped waivers; consumed by `fg-32`/`fg-36`)
- **fg-52** spec review, effort/risk scoring and policy-gated auto-merge (separate reviewer/estimator/merger; default off; shadow before canary)

### Phase C - Quality and operations
9. **fg-45** ticket quality gates and Definition of Ready (includes the pre-implementation risk review; merged #199)
10. **fg-51** requirement traceability (after fg-32, fg-36 and fg-45; start in `warn`, enforce after the pilot)
11. **fg-37** evaluation harness
12. **fg-38** budgets and routing
13. **fg-39** repo environment profiles (merged #237)
14. **fg-41** observability, replay and audit
15. **fg-42** privacy and redaction (after fg-41, because event/artifact retention depends on it)
16. **fg-52** spec review, effort/risk scoring and policy-gated auto-merge (after fg-37/fg-41 and the review/merge loop; shadow first)
17. **fg-46** flow observability (in review #657; promoted after the full build -> review -> fix -> merge cycle completed)

### Phase D - Scale
18. **fg-40** multi-agent orchestration (merged #645)
19. fg-30 Phase 3 residual plan-gate/multi-agent integration (`fg-45`/`fg-40` own the components); autonomy policy and auto-merge are owned by fg-52 (write 03/04 when scheduled)

## How to use these suites

Run `node planning/check-planning.js` before opening a planning PR, and follow
`planning/README.md` §Review policy (independent reviewer, evidence-backed
findings, blocking-only fix rounds). `03` is the canonical verification matrix
and review record; `05` is the operational runbook.

Each directory follows the planning template:

- `00_ARCHITECT_CHECKLIST.md` - decisions and delivery checklist
- `01_ARCHITECT_REQUIREMENT.md` - problem, goals, requirements, acceptance criteria
- `02_ARCHITECT_DESIGN.md` - architecture, data model, flow, rollout

`03_ARCHITECT_IMPLEMENTATION.md` and `04_SPECIFICATION.md` are written when a ticket is scheduled for implementation.

These are **roadmap-level** suites. `00` records decisions and the testing checklist, `01` includes Impact Analysis, Known Unknowns and Important Design Decisions, and `02` covers architecture, data model, flow and rollout. `03`/`04` add the implementation steps, the full test plan and the file-level specification when the ticket is scheduled. Older suites written before this convention may still omit those sections.

Schema convention: new harness tables use UUID primary keys (`UUID PRIMARY KEY DEFAULT gen_random_uuid()`), but foreign keys to existing tables (`tickets.id`, `projects.id`, `users.id`, `agents.id`) are `BIGINT` with real `REFERENCES`. Existing BIGSERIAL tables stay as they are. Keep this in every new suite.
