# 03_ARCHITECT_IMPLEMENTATION.md - Spec Review, Effort/Risk Scoring, and Policy-Gated Auto-Merge (fg-52)

> **Owns:** work order, per-file changes, verification matrix, review record, results.
> **Not here:** requirements (`01`), design (`02`), status (`00`).

## Work order

1. Add the assessment/review/policy/policy-change/global-control/decision tables and migration(s), then register the SQL file in `backend/src/migrations/apply.js` (array order).
2. Add the structured spec schema and spec-revision hash.
3. Add the independent spec-review pass (read-only, structured findings, bounded rounds). **Done in #546.**
4. Add the estimator pass and rubric; bind the assessment to the spec revision. **Done in #546.**
5. Add the per-project policy model, fixed security baseline, validation, authorization, required gates, quotas and append-only policy-change audit.
6. Add the deterministic gate engine and policy tiers (`off`, `auto_approve`, `shadow`, `auto_merge_low_risk`).
7. Add the independent merge agent; the final-diff re-score is done in #555 (D11) and only the independent merge actor remains (D16).
8. Add ticket/project API and UI: assessment panel, policy settings, veto/force-review.
9. Add shadow rollout plus the project and platform-global kill switches; canary enablement is deferred (D9).
10. Add decision metrics and rollback hooks; estimated-vs-actual calibration is deferred (D2).
11. Run unit, API, frontend and integration tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/084_autonomy_policy.sql` | CREATE | Review/assessment/policy/policy-change/global-control/decision tables, rollback. |
| `backend/src/migrations/apply.js` | MODIFY | Register 084 in `SQL_FILES` array order. |
| `backend/src/services/SpecReviewService.js` | CREATE | Revision hash, structured reviews, bounded rounds, approve gate. |
| `backend/src/services/RequirementTraceService.js` | MODIFY | Expose capped/parse-failed/errors from the latest computed event. |
| `backend/src/services/AssessmentService.js` | CREATE | Effort/risk/confidence validation, band derivation, spec binding, provenance. |
| `backend/src/services/AutonomyPolicyService.js` | CREATE | Per-project policy, fixed additive baseline, kill switches, append-only policy-change audit. |
| `backend/src/services/AutonomyGateService.js` | CREATE | Deterministic gates and the shadow `would_merge` / `downgraded` decision. |
| `backend/src/services/AutoMergeService.js` | DEFERRED | Independent merge actor and merge-only client (**D16**); the D11 re-score lives in `AutonomyGateService`. |
| `backend/src/services/GitHubService.js` | DEFERRED | Narrow merge API path, only with the merge actor (**D16**). |
| `backend/src/api/autonomy.js` | CREATE / MODIFY | Policy, global control, spec-review, assessment, decision, state, final-diff and veto routes. |
| `backend/src/api/v1/index.js` | MODIFY | Mount the autonomy router. |
| `backend/src/api/openapi-spec.js` | PARTIAL | #547 documents the state route; slice 4 documents the final-diff `ticketId` path and generated client. |
| `frontend/src/api/generated/**` | DONE | Regenerated `AutonomyService`; slice 4 adds the final-diff `ticketId` parameter. |
| `agent/src/main/java/com/vibecode/agent/harness/SpecReviewWorker.java` | CREATE | Reviewer-runtime cycle: shadow/effective-kill-switch/revision gating; one model call per poll (review, then the estimator on the next poll). |
| `agent/src/main/java/com/vibecode/agent/harness/AutonomySpecReviewPromptBuilder.java` | CREATE | Read-only review and estimator prompts; untrusted delimiting, budgets, author-effort stripping. |
| `agent/src/main/java/com/vibecode/agent/harness/AutonomyResultParser.java` | CREATE | Strict structured review/assessment parsing; malformed output persists nothing. |
| `agent/src/main/java/com/vibecode/agent/service/ApiService.java` | MODIFY | Planning-phase list, autonomy state read, spec-review and assessment writes. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` | MODIFY | Build the spec-review worker with the harness reviewer and poll it on reviewer runtimes. |
| `backend/src/services/PermissionService.js` | DONE | No new permission was needed; policy uses `PROJECT_UPDATE` and the global control stays `super_admin`. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` | DONE | Spec review and estimation run in the separate `SpecReviewWorker`, not in the implementer. |
| `agent/src/main/java/com/vibecode/agent/harness/AutoMergeClient.java` | DEFERRED | Merge-agent client, reviewed SHA/evidence handoff (**D16**). |
| `frontend/src/components/TicketAutonomyPanel.vue` | CREATE | Spec review, assessment, decision, shadow evaluate and veto panel. |
| `frontend/src/components/ProjectAutonomyPanel.vue` | CREATE | Tier, kill switch, deny paths and super-admin global control. |
| `frontend/src/api/autonomy.ts` | CREATE | Typed ticket/project/global autonomy client. |
| `frontend/src/views/TicketDetail.vue` | MODIFY | Mount the ticket autonomy panel. |
| `frontend/src/views/ProjectDetail.vue` | MODIFY | Add the Autonomy tab and mount the project panel. |
| Tests | CREATE | Backend: `autonomyPolicy.test.js`, `autonomySpecAssessment.test.js`, `autonomyGate.test.js`, `autonomyRoutes.test.js`, real-PG migration. Frontend: `ticketAutonomyPanel.test.ts`, `projectAutonomyPanel.test.ts`; agent/merge tests follow. |

## Verification matrix

| Requirement | Layer | Test / command | Evidence |
|---|---|---|---|
| FR1 | Unit/API | spec schema requires problem/scope/acceptance/affected areas/test/security/rollback; simple template path | `npm test` |
| FR2 | Unit/integration | separate reviewer context returns structured findings; cannot edit spec | `npm test`; #546 `SpecReviewWorkerTest` + read-only OpenCode session |
| FR3 | Unit | blocking findings loop bounded; spec revision change invalidates review/assessment; next round is derived monotonically | `npm test`; `autonomySpecAssessment.test.js`; #546 skips a `request_changes` review until the revision changes |
| FR4 | Unit/API | assessment stores effort/risk/confidence/signals/missing-info/rationale/provenance | `npm test`; `autonomySpecAssessment.test.js` (slice 1) |
| FR5 | Unit/review | rubric anchors and separate estimator; author self-estimate ignored | `npm test`; #546 strips the author effort metadata before the estimator prompt |
| FR6 | Unit/API | each in-scope tier (`off`, `shadow`) and the default `off` behave correctly; `auto_approve` and `auto_merge_low_risk` stay rejected until D9 | `npm test`; slice 1 covers `off`/`shadow` and rejects the rest (D9) |
| FR7 | Unit/API | per-project policy validation, authorization, additive deny paths, additive baseline, required gates, project kill switch and append-only policy-change audit; threshold/required-gate/quota overrides are D10; global control is `super_admin`-only | `npm test`; slice 1 covers tier/kill switch/additive deny paths/baseline/audit and rejects deferred threshold/required-gate/quota overrides (D10) |
| FR8 | Unit/integration | each deterministic gate blocks independently; model cannot waive; baseline cannot be cleared by project config | `npm test`; slice 1 derives provider evidence and covers baseline, readiness, traceability/SHA/capped/parse, limits, CI and test deletion |
| FR9 | Unit/integration | merge actor is separate, cannot edit/push/bypass, only merges on `allow` | deferred (**D16**, with D9) |
| FR10 | Unit/integration | final-diff mismatch/unexpected path/missing test downgrades | `autonomyGate.test.js` clean/grown/unscored (helper + full `decide`)/line-growth cases; `autonomyRoutes.test.js` final-diff route/OpenAPI contract (slice 4 #555) |
| FR11 | Unit/API | assessments/decisions/policy changes/vetoes/merges/rollbacks audited; policy changes record before/after and `scope`; the scope/project/name CHECK rejects mixed rows; global vs deleted-project rows stay distinguishable; actual effort comes from fg-37/fg-41 | `npm test`; slice 1 covers policy-change/decision audit; calibration deferred (D2) |
| FR12 | Frontend | assessment/policy/veto UI renders and propagates errors | `ticketAutonomyPanel.test.ts`, `projectAutonomyPanel.test.ts`, `projectDetailRouting.test.ts`, `TicketDetail.cy.ts`; `npm test -- --run`; `npm run typecheck`; dashboards deferred (D12) |
| FR13 | Unit/integration | shadow records would-merge without merge; canary stops on project or global kill switch; project cannot override global | slice 1 covers shadow + kill switch + human veto (D9 defers canary) |
| FR14 | Unit/integration | missing readiness/dependency/traceability blocks autonomy | integration test |
| FR15 | Unit/integration | `auto_merge_low_risk` stays disabled until D6/D7, calibration and security review pass | `modeValue` rejects the tier until D9; D16 owns the actor |
| NFR1 | Unit/adversarial | prompt-injection spec/repo content does not execute or change policy | adversarial review test |
| NFR2 | Unit/integration | auth/billing/migrations/secrets/infra/protected/dependency changes always human, including with empty `additional_deny_paths`; baseline classifier covers the real auth paths (`backend/src/auth.js`, `backend/src/api/routes.js`, `backend/src/middleware/auth.js`, `backend/src/api/permissions.js`, `backend/src/services/PermissionService.js`, `backend/src/validators/auth.js`), Jenkinsfile, nested Dockerfile*/docker-compose*, package manifests and pom files | `autonomyPolicy.test.js` baseline regression (slice 1) |
| NFR3 | Review/unit | author/reviewer/estimator separation is enforced by the agent runtime; backend actor-separation rejection is D13 and the independent merger is D16 | role tests; review record; 00 checklist |
| NFR4 | Unit/integration | missing assessment/low confidence/audit failure defaults to human | `autonomyGate.test.js` evidence/waiver/SHA/capped/parse/test-deletion/veto fail-closed tests (slice 1) |
| NFR5 | API/integration | policy/waiver permissions, `super_admin`-only global control, audit and least-privilege access | API tests |
| NFR6 | Review/measurement | cost/latency budget documented and measured; cheap reviewer path | shadow metrics |
| NFR7 | Review/calibration | model diversity/calibration report before canary | deferred (calibration D2/fg-37; canary D9); no report in this delivery |
| NFR8 | Integration | revert/rollback path and post-merge alert | fg-36 integration |

## Review record

| Round | Finding | Resolution | Status |
|---|---|---|---|
| 0 | Plan review pending | — | open |
| 1 | Dependency graph omitted `bp-134`; fg-37/fg-41 order inconsistent; policy ownership overlapped fg-30 Phase 3/fg-36; security baseline was configurable; FR7 gates/quotas and policy-change audit were missing; `ProjectSettings.vue` did not exist | Added bp-134 everywhere, ordered fg-52 after fg-37/fg-41, declared fg-52 the single autonomy owner, added a fixed additive baseline and global kill switch, added additional gates/quotas plus `autonomy_policy_changes`, and moved UI work to `ProjectDetail.vue` | resolved |
| 2 | Baseline named a nonexistent `backend/src/api/auth.js` and missed real auth files; policy audit used `ON DELETE SET NULL`; fg-30 still defined autonomy modes; missing apply/OpenAPI/generated-type/global-permission/actual-effort/spec-store details | Replaced the auth paths and added a baseline regression, added `scope`/`project_name` with no FK, removed the fg-30 autonomy field, registered the migration, and specified OpenAPI/type regeneration, `super_admin` control, actual-effort source and planning-file spec storage | resolved |
| 3 | fg-30 still claimed policy/budget outcomes and UI; the policy-audit scope had no DB constraint; D6/D7 ownership timing was ambiguous | Updated fg-30's Phase 3 title/outcomes, impact rows and acceptance criteria to point at fg-52/fg-38, added the scope/project/name CHECK and tests, and gated `auto_merge_low_risk` on D6/D7 | resolved |
| 4 | fg-30 over-assigned runtime tool/command permissions to fg-52; the rollout step omitted the D6/D7 gate | Restored runtime permissions to fg-30/fg-34, limited fg-52 to autonomy/approval/merge, added FR15 and repeated the D6/D7 gate in rollout | resolved |
| 5 | 084 had a check-constraint name collision and failed on a fresh DB; the gate trusted caller evidence (empty input could produce `would_merge`); traceability ignored waivers/reviewed SHA; a veto did not block later decisions; nested Dockerfiles/compose files escaped the baseline; deferred overrides were exposed; review rounds were bypassable with `round: 0` | Renamed the constraint and added a real-PG migration test; derived diff/checks/SHA evidence server-side and fail closed on missing evidence; added waived/capped/SHA/veto gates; broadened the deploy baseline; restricted policy fields to the first delivery; derived the next review round from stored rows. | resolved (#541) |
| 6 | The `capped` gate check was dead because `getLatest()` did not return it; deleted test files counted as `testsChanged`; concurrent reviews could both claim `MAX(round)+1`; evidence used the GitHub-only diff helper. | `getLatest()` now returns capped/parse-failed/errors in one query; the gate downgrades capped/parse-failed traces and `tests_deleted`; evidence uses provider-neutral `getReviewDiff`; a unique `(ticket, revision, round)` index plus 23505 handling closes the round race. | resolved (#541) |
| 7 | FR7/FR12/D10 still called deny-path overrides deferred even though the UI and backend ship additive deny paths; the slice 3 Results row was stale; buttons were unstyled, Evaluate was visible without the permission and its notice ignored the actual decision; global-control/effective-kill-switch/view integration lacked tests; a global fetch failure hid the project form; the 9th tab could overflow. | Split the docs: additive deny paths are in the first delivery, only threshold/required-gate/quota overrides remain D10; refreshed the Results row and added this review record; styled the panel buttons, gated Evaluate with `TICKET_STATUS_CHANGE`, used the returned decision in the notice; added global-control, effective-kill-switch, view-integration and error tests; split global loading; added `flex-wrap` to the tabs. The Cypress detail test now intercepts the autonomy request and the panel fails closed on a malformed state. | resolved (#545) |
| 8 | The final-diff gate skipped the estimate comparison when `signals.files` was missing/invalid and treated `null` as 0; line growth was not compared; the new route had no OpenAPI path parameter; PENDING/roadmap/03 still contradicted 00. | Added `final_diff_unscored` for missing/negative/null/non-number file signals, optional line-growth comparison with a full `decide` test, removed the redundant category loop (the unconditional baseline handles it), added the final-diff OpenAPI path + generated client + contract test, and corrected PENDING/roadmap/03. | resolved (#555) |
| 9 | Blocking: PENDING.txt and `03` still called the D11 final-diff re-score deferred while slice 4 is in review; the Results row cited a SHA whose test count did not match. Nits: only the helper covered invalid `signals.files`; the OpenAPI description claimed category comparison; `collectEvidence` was a new unused export; a blank line split the review table. | Removed the re-score from the deferred list in PENDING/`03`, updated first-delivery wording, added a full `decide` unscored-path regression test, reworded the final-diff OpenAPI description and regenerated the spec, dropped the unused `collectEvidence` export, aligned the Results SHA with the 3197-test commit, and kept row 9 contiguous. | resolved (#555) |

## Cost and latency bounds

The extra passes are deliberately bounded: **one model call per poll**
(`SpecReviewWorker.MAX_PASSES_PER_CYCLE`), one review pass per spec revision and
one assessment per approved revision, prompts capped at 160k characters with
per-document and total-document budgets, and only planning/plan-approval tickets
in `shadow` projects are considered. An approval does not chain into the
assessment in the same poll: the assessment runs on the next poll, so a failed
or malformed pass still consumes the single-call budget. A `request_changes`
review stops the cycle until the author publishes a new revision, so the
reviewer cannot loop on the same spec. The worker also honours the effective
kill switch (environment, platform-global or project) returned with the
autonomy state. The reviewer and estimator reuse the reviewer runtime's
configured model; independent pass budgets are an fg-38 concern. A ticket
whose pass fails every poll still consumes the per-poll call and can starve
later planning tickets; per-ticket failure backoff/rotation is deferred to
D15.

## Results

| Date | Commit | Verification | Outcome |
|---|---|---|---|
| 2026-12-11 | `44302c3c` (merged #541) | backend 223 suites / 3190 tests; real-PG migration test 1/1; frontend 748/75; typecheck; planning 6 migrated + claims 0/0; Jenkins PR-541 #6 | Slice 1 merged: policy, assessment, spec-review storage and the shadow `would_merge`/`downgraded` backend. Capped/parse-failed traceability, deleted test files and the review-round race are gated. Independent reviewer/estimator passes, UI and merge actor follow. |
| 2026-12-13 | `da67b0a5` | frontend 762 tests / 77 files; Cypress component 71/71; `vue-tsc` clean; backend unchanged 223/3190 | Slice 3: `TicketAutonomyPanel` renders the spec review, assessment, decisions, effective kill switch and gated shadow evaluation/veto; `ProjectAutonomyPanel` adds the Autonomy tab with tier, kill switch, additive deny paths, split global-control loading and super-admin control; typed `api/autonomy.ts`; view integration, Cypress detail request and malformed-state guards covered. Merge actor and final-diff re-score (D11) remain. |
| 2026-12-11 | `8727ea95` | backend 223 suites / 3190 tests; real-PG migration test 1/1; lint 0 errors | Review fixes: `RequirementTraceService.getLatest` now exposes `capped`, `parseFailed` and parse errors from the computed event, and the gate downgrades all three; deleted test files produce `tests_deleted` instead of counting as coverage; review evidence uses provider-neutral `git getReviewDiff`; a unique `(ticket_id, spec_revision, round)` index plus 23505 handling makes the review-round bound race-safe. |
| 2026-12-11 | `e55670bd` | backend 223 suites / 3182 tests; real-PG migration test 1/1; lint 0 errors | Review fixes: renamed the 084 explicit scope constraint (fresh-DB apply works), added a real-PostgreSQL apply/rollback/re-apply test, derived paths/diff stats/CI/test/SHA evidence from the provider instead of the caller, fail on waived/capped/SHA-mismatched traceability, a veto now blocks later decisions, nested Dockerfiles/compose files are baseline, policy updates are restricted to `mode`/`killSwitch`/additive deny paths (D10), and spec-review rounds are derived monotonically from stored reviews. |
| 2026-12-11 | `f2c9b561` | backend 223 suites / 3177 tests; frontend 748/75; lint 0 errors | Slice 1: migration 084 adds spec reviews, assessments, per-project policy, global control, decisions and append-only policy changes. `SpecReviewService` binds reviews to a canonical planning hash and bounds rounds; `AssessmentService` validates effort/risk/confidence and band provenance; `AutonomyPolicyService` owns the fixed additive baseline, kill switches and audit; `AutonomyGateService` records shadow `would_merge`/`downgraded` decisions without merging. Spec-review/assessment agent passes, UI and the merge actor follow. |
| 2026-12-13 | `87bb837d` (merged #546; review fixes in `55879b8a`) | agent 1458 tests (43 new); backend 223 suites / 3190 tests; frontend 748/75; lint/typecheck clean; Jenkins PR-546 #4/#5 | Slice 2 merged: the reviewer runtime runs a read-only spec review over the canonical planning documents and, after an approval, a separate estimator pass on the next poll. Shadow/effective-kill-switch/revision gating, strict parsing, deep redaction, one model call per poll (including failed attempts) and resumed assessment are covered. UI and merge actor remain. |
| 2026-12-14 | `c8550a59` (merged #547, `e5824968`) | backend 223 suites / 3190 tests; frontend 748/75; lint/typecheck clean; Jenkins PR-547 #2 | Contract closeout: pg returns `NUMERIC` as a string, so `confidence` is normalized to a number in both the autonomy-state read and the assessment write response; the state OpenAPI documents `ticketId`, the response shape and the effective `killSwitch`; schema/client regenerated and both confidence paths pinned with route tests. |
| 2026-12-14 | `b84711df` (merged #545) | frontend 762 tests / 77 files; typecheck clean; backend unchanged 223/3190; Jenkins PR-545 #10 | Slice 3 merged: `TicketAutonomyPanel` (review, assessment, decisions, effective kill switch, gated shadow evaluation and veto) and `ProjectAutonomyPanel` (tier, kill switch, additive deny paths, split global-control loading and super-admin control) with typed `api/autonomy.ts` and view integration. The independent merge actor (FR9) and final-diff re-score (D11) remain. |
| 2026-12-14 | #553 (closeout) | frontend 762/77; backend 223/3190 (unchanged); planning 5 migrated after the move (6 before) + claims 0/0 | First delivery closed: slices #541, #546 and #545 merged; `off`/`shadow` shipped at closeout. The independent merge actor (FR9) remains deferred to D16 and the D9 auto-merge milestone; the final-diff re-score (D11) shipped in slice 4 (#555). D13 backend actor rejection, D14 live smoke and D15 failure rotation remain open. |
| 2026-12-14 | `d6534f26` | backend 223 suites / 3197 tests; agent 1458; frontend 762/77; `vue-tsc` clean | Slice 4: `POST /tickets/:id/autonomy/final-diff` re-reads the provider diff, requires a finite `signals.files` (otherwise `final_diff_unscored`), compares file/line growth with the estimate, and records a shadow `would_merge`/`downgraded` decision. The route documents `ticketId` and the generated client passes it; global-control load failures hide the unknown state/button. |
| 2026-12-14 | `757d599c` (merged #555) | backend 223 suites / 3197 tests; agent 1458; frontend 762/77; `vue-tsc` clean; Jenkins PR-555 #5 | Slice 4 merged: D11 final-diff re-score shipped; the independent merge actor remains deferred to D16 and the D9 auto-merge milestone. |
