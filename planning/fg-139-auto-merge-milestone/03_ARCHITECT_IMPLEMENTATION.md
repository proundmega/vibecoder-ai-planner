# 03 — Implementation (fg-139)

## Plan

1. **Role enums, backend separation and merger role** — widen the closed
   role enums (056 DB checks, backend validators/services, Java role enum/
   parser/supervisor/storage policy), add `085_autonomy_canary.sql` plus its
   `085_autonomy_canary_rollback.sql` and register 085 in `apply.js` array
   order after 084, add the `merger` role/grant and actor-separation rejection
   on the merge path — verify: `npm test -- autonomyMergeActor.test.js` and the
   migration/rollback tests.
2. **Merge-only client and final-diff precondition** — narrow agent client,
   backend re-checks allow/allowlist/stage/actor/final-diff/reviewed SHA —
   verify: agent contract test + backend route test.
3. **Queue and revert consumption** — enqueue with `expectedHeadSha`, process
   through the fg-36 queue, link decision/queue/incident on failure and invoke
   the existing rollback — verify: integration test.
4. **Rollout stage, allowlist, cap and evidence gate** — global control stage,
   canary allowlist, daily cap and `autonomy_canary_evidence` gate for the
   non-shadow tiers only (`shadow` keeps fg-52 rules) — verify:
   `autonomyCanary.test.js` and `autonomyPolicy.test.js`.
5. **`auto_approve` transition hook** — backend auto-transitions to
   `human_approval` only when the tier, stage, allowlist and gates pass —
   verify: route/service test.
6. **Spec-pass failure backoff (D15)** — per-ticket counter, bounded backoff
   and rotation — verify: agent test.
7. **Observability, audit and UI** — decision/queue/revert audit fields, events
   and panel state; regenerate OpenAPI and frontend client — verify:
   route tests + frontend tests + typecheck.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/085_autonomy_canary.sql` | CREATE | Widen the three 056 role CHECK constraints (`agent_node_grants.role`, `provider_models.roles`, `agent_runtimes.role`) to include `merger`; rollout stage + audit, canary project allowlist, canary evidence, decision queue/merge links (`model_id` stays NOT NULL). |
| `backend/src/migrations/085_autonomy_canary_rollback.sql` | CREATE | Drop the new tables/columns and restore the 056 role CHECK constraints. |
| `backend/src/migrations/086_autonomy_allow_decision.sql` | CREATE | Add the explicit `allow` decision value for canary auto-merge. |
| `backend/src/migrations/086_autonomy_allow_decision_rollback.sql` | CREATE | Restore the fg-52 decision vocabulary. |
| `backend/src/migrations/apply.js` | MODIFY | Register `085_autonomy_canary.sql` after 084 and `086_autonomy_allow_decision.sql` after 085. |
| `backend/src/services/AutonomyPolicyService.js` | MODIFY | Effective tier resolution from stage/allowlist/kill switch; stage/allowlist updates with audit. |
| `backend/src/services/AutonomyGateService.js` | MODIFY | Actor-separation check, `auto_approve`/`allow`/`merged`/`downgraded` decisions, canary evidence gate hook and `reviewApprovalGate` reviewer-transition check. |
| `backend/src/services/AutoMergeService.js` | CREATE | Backend merge orchestration: re-check keys/identity/final-diff/cap, enqueue, record result, invoke revert on failure. |
| `backend/src/services/MergeQueueService.js` | MODIFY | Pre-link/link the autonomy decision, re-check the kill switch for queued autonomy entries, record `merged` and queue metadata; enforce expected head. |
| `backend/src/services/PostMergeRollbackService.js` | MODIFY | Link the revert incident to the autonomy decision (`revert_incident_id`) with the existing notification/audit alert path. |
| `backend/src/services/CanaryEvidenceService.js` | CREATE | Append-only evidence records, expiry and completeness check. |
| `backend/src/api/autonomy.js` | MODIFY | Global stage, allowlist and evidence routes; OpenAPI JSDoc. |
| `backend/src/api/git.js` | MODIFY | Accept merger-role credential on the merge route with backend re-checks. |
| `backend/src/api/review.js` | MODIFY | `auto_approve` transition hook after reviewer approval and gates; 409 `CANARY_NOT_ENABLED`/`AUTO_APPROVE_BLOCKED`, audit metadata and OpenAPI contract. |
| `backend/src/middleware/agentRole.js` | MODIFY | Add `merger` to runtime role/grant checks; keep edit/push/approve denied. |
| `backend/src/validators/agentFleet.js` | MODIFY | Allow `merger` in the `ROLE` schema. |
| `backend/src/validators/providerRegistry.js` | MODIFY | Allow `merger` in the provider-model `ROLE` schema. |
| `backend/src/services/AgentNodeService.js` | MODIFY | Add `merger` to `ROLES`; allow the merger runtime declaration with a model tagged `merger`. |
| `backend/src/services/ProviderRegistryService.js` | MODIFY | Add `merger` to `ROLES`; accept it in model create/patch and update role error messages. |
| `backend/src/services/ProviderService.js` | MODIFY | Keep `roleForTicket` aware of the closed role set (merger is never a ticket role). |
| `backend/src/validators/autonomy.js` | MODIFY | Stage, allowlist and evidence schemas. |
| `agent/src/main/java/com/vibecode/agent/harness/AutoMergeClient.java` | CREATE | Merge-only client: single merge request pinned to the reviewed SHA; the backend re-checks allow/final-diff/actor separation; no edit/push. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` | MODIFY | Wire the merger role/runtime and client; keep build/review loops disabled for it; per-ticket retry cooldown avoids duplicate audit requests. |
| `agent/src/main/java/com/vibecode/agent/model/Ticket.java` | MODIFY | Read backend camelCase `prUrl` and `reviewedSha` (with snake_case aliases) and `phase`. |
| `backend/src/__tests__/mergerRoleDenial.test.js` | CREATE | FR2/NFR4 explicit denial of a granted merger runtime on edit, push/review, approve and review-write routes. |
| `agent/src/main/java/com/vibecode/agent/config/AgentConfig.java` | MODIFY | `parseRole` accepts `merger`; add `isMerger` and role documentation. |
| `agent/src/main/java/com/vibecode/agent/supervisor/RuntimeConfig.java` | MODIFY | Add `Role.MERGER("merger")` and accept it in `Role.fromWire`; keep the `model` requirement. |
| `agent/src/main/java/com/vibecode/agent/supervisor/StoragePolicy.java` | MODIFY | Explicit bounded workspace case for `merger`. |
| `agent/src/main/java/com/vibecode/agent/supervisor/SupervisorMain.java` | MODIFY | Validate/spawn the merger declaration with its project grant. |
| `agent/src/main/java/com/vibecode/agent/harness/SpecReviewWorker.java` | MODIFY | Per-ticket failure counter, bounded backoff and rotation. |
| `frontend/src/components/ProjectAutonomyPanel.vue` | MODIFY | Stage/allowlist/evidence readiness and canary state, tier gating and super-admin stage/allowlist controls; no dashboard. |
| `frontend/src/components/TicketAutonomyPanel.vue` | MODIFY | Merger actor, reviewed SHA, queue/merge/revert outcome and `allow` decision. |
| `frontend/src/api/autonomy.ts` | MODIFY | Typed stage/allowlist/evidence calls and decision audit fields. |
| `frontend/src/api/generated/services/AutonomyService.ts` | MODIFY | Regenerated client. |
| `frontend/src/api/generated/services/ProjectsService.ts` | MODIFY | Regenerated client (project evidence routes). |
| `frontend/src/api/generated/services/GitService.ts` | MODIFY | Regenerated merge route security contract. |
| `backend/src/api/openapi-generated.json` | MODIFY | Regenerated from JSDoc. |
| `backend/src/__tests__/autonomyMergeActor.test.js` | CREATE | FR1/FR4/NFR4/NFR5 actor separation, cap, error codes and queue handoff. |
| `backend/src/__tests__/autonomyCanary.test.js` | CREATE | FR5/FR6/NFR1/NFR5 stage, allowlist, cap and evidence gate. |
| `backend/src/__tests__/autonomyPolicy.test.js` | MODIFY | Stage/allowlist/evidence gating and canary state. |
| `backend/src/__tests__/autonomyGate.test.js` | MODIFY | FR4/NFR3 final-diff gate, baseline regression and `reviewApprovalGate` canary/deterministic checks. |
| `backend/src/__tests__/reviewApproveRoute.test.js` | MODIFY | FR5 `auto_approve`/`allow` reviewer transition, canary-key and deterministic-gate 409 blocks. |
| `backend/src/__tests__/autonomyRoutes.test.js` | MODIFY | FR2/FR4/NFR2 merge route, final-diff block, audit fields. |
| `backend/src/__tests__/integration/autonomyMerge.test.js` | CREATE | FR1/FR3/FR4/NFR2/NFR6 real-PG success path, mid-queue kill switch and rollback incident link. |
| `backend/src/__tests__/integration/autonomyCanaryMigration.integration.test.js` | CREATE | 085/086 apply, roll back and re-apply on real PostgreSQL. |
| `backend/src/__tests__/agentFleetMigration.test.js` | MODIFY | 085 widens the 056 role constraints; rollback restores them. |
| `backend/src/__tests__/agentNodes.test.js` | MODIFY | Grant route accepts `merger` and rejects an unknown role. |
| `backend/src/__tests__/agentNodeService.test.js` | MODIFY | Merger grant/runtime declaration with a `merger`-tagged model. |
| `backend/src/__tests__/providerRegistry.test.js` | MODIFY | `merger` accepted in provider-model roles; validator/service errors updated. |
| `backend/src/__tests__/providerService.test.js` | MODIFY | `roleForTicket` never treats `merger` as a ticket role. |
| `backend/src/__tests__/mergeQueueService.test.js` | MODIFY | Queue worker/mock coverage for autonomy decisions. |
| `backend/src/__tests__/postMergeRollbackService.test.js` | MODIFY | Rollback links the incident to the autonomy decision and emits the alert. |
| `agent/src/test/java/com/vibecode/agent/harness/AutoMergeClientTest.java` | CREATE | FR2 merge-only client contract. |
| `agent/src/test/java/com/vibecode/agent/harness/SpecReviewWorkerTest.java` | MODIFY | FR7 backoff and rotation. |
| `agent/src/test/java/com/vibecode/agent/config/AgentConfigRoleTest.java` | MODIFY | `AgentConfig.parseRole` accepts `merger` and keeps build/review loops off. |
| `agent/src/test/java/com/vibecode/agent/supervisor/RuntimeConfigTest.java` | MODIFY | `Role.fromWire("merger")` parses and the model requirement stays. |
| `frontend/src/__tests__/projectAutonomyPanel.test.ts` | MODIFY | Stage/evidence/canary state, blocked-tier gating, stage and allowlist controls. |
| `frontend/src/__tests__/ticketAutonomyPanel.test.ts` | MODIFY | Merger actor, queue/merge/revert outcome and `allow` decision. |
| `planning/fg-139-auto-merge-milestone/05_RUNBOOK.md` | CREATE | D14 live shadow smoke, pre-canary evidence, staged enablement and rollback procedure. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + integration | `backend/src/__tests__/autonomyMergeActor.test.js`, `backend/src/__tests__/integration/autonomyMerge.test.js`, `backend/src/__tests__/agentFleetMigration.test.js` | shared identity rejected; missing identity fails closed; distinct merger allowed; 085 widens the 056 role checks and rollback restores them; real-PG auto-merge succeeds with distinct actors | `npm test -- autonomyMergeActor.test.js agentFleetMigration.test.js` + `npm run test:integration -- autonomyMerge.test.js` |
| FR2 | Backend + Agent | `backend/src/__tests__/mergerRoleDenial.test.js`, `backend/src/__tests__/gitRoutes.test.js`, `agent/src/test/java/com/vibecode/agent/harness/AutoMergeClientTest.java`, `agent/src/test/java/com/vibecode/agent/AgentAppMergerTest.java` | granted merger denied edit/push/approve/review; granted merger can request a merge; merge client is merge-only and pinned to the reviewed SHA; backend re-checks allow/final-diff | `npm test -- mergerRoleDenial.test.js gitRoutes.test.js` + `mvn -q -Dtest=AutoMergeClientTest,AgentAppMergerTest test` |
| FR3 | Backend integration | `backend/src/__tests__/integration/autonomyMerge.test.js` | enqueue with expected head through the real queue, provider merge, decision/queue/merge links; rollback incident links the autonomy decision | `npm run test:integration -- autonomyMerge.test.js` |
| FR4 | Backend | `backend/src/__tests__/autonomyMergeActor.test.js`, `backend/src/__tests__/autonomyGate.test.js`, `backend/src/__tests__/autonomyRoutes.test.js` | final-diff downgrade/SHA mismatch returns `FINAL_DIFF_BLOCKED` and no queue entry; other gate failures use `AUTO_MERGE_BLOCKED`; gate echoes `reviewedSha` | `npm test -- autonomyMergeActor.test.js autonomyGate.test.js autonomyRoutes.test.js` |
| FR5 | Backend + frontend | `backend/src/__tests__/autonomyCanary.test.js`, `backend/src/__tests__/autonomyPolicy.test.js`, `backend/src/__tests__/autonomyGate.test.js`, `backend/src/__tests__/reviewApproveRoute.test.js`, `frontend/src/__tests__/projectAutonomyPanel.test.ts` | stage + allowlist + project tier all required for the non-shadow tiers; defaults off/empty; `shadow` records without either; canary gate/merge path enforces keys; reviewer auto-approval transitions only on `auto_approve`/`allow` and human callers bypass; panel shows readiness and disables blocked tiers | `npm test -- autonomyCanary.test.js autonomyPolicy.test.js autonomyGate.test.js reviewApproveRoute.test.js autonomyMergeActor.test.js` + `npm test -- --run projectAutonomyPanel.test.ts` |
| FR6 | Backend | `backend/src/__tests__/autonomyCanary.test.js`, `backend/src/__tests__/autonomyPolicy.test.js`, `backend/src/__tests__/autonomyRoutes.test.js` | missing/expired/incomplete evidence returns 409; three current records allow; human approver required; security_review super_admin-only | `npm test -- autonomyCanary.test.js autonomyPolicy.test.js autonomyRoutes.test.js` |
| FR7 | Agent | `agent/src/test/java/com/vibecode/agent/harness/SpecReviewWorkerTest.java` | failing ticket backs off, emits event and does not starve others | `mvn -q -Dtest=SpecReviewWorkerTest test` |
| NFR1 | Backend | `backend/src/__tests__/autonomyPolicy.test.js` | unset/invalid stage and env kill switch deny; global switch beats project tier/allowlist | `npm test -- autonomyPolicy.test.js` |
| NFR2 | Backend + frontend + integration | `backend/src/__tests__/autonomyMergeActor.test.js`, `backend/src/__tests__/integration/autonomyMerge.test.js`, `backend/src/__tests__/postMergeRollbackService.test.js`, `frontend/src/__tests__/ticketAutonomyPanel.test.ts` | decision/queue/merge/revert audit fields present and linked; rollback links `revert_incident_id`; ticket panel shows actor/queue/merge/revert outcome | `npm test -- autonomyMergeActor.test.js postMergeRollbackService.test.js` + `npm run test:integration -- autonomyMerge.test.js` + `npm test -- --run ticketAutonomyPanel.test.ts` |
| NFR3 | Backend | `backend/src/__tests__/autonomyGate.test.js` | baseline paths still human-only on a canary project with empty additional deny paths | `npm test -- autonomyGate.test.js` |
| NFR4 | Backend + Agent | `backend/src/__tests__/autonomyMergeActor.test.js`, `backend/src/__tests__/agentNodeService.test.js`, `backend/src/__tests__/providerRegistry.test.js`, `backend/src/__tests__/providerService.test.js`, `agent/src/test/java/com/vibecode/agent/config/AgentConfigRoleTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/RuntimeConfigTest.java` | forged role/grant headers denied; validators/services accept `merger`; Java `Role`/`AgentConfig` accept `merger`; node identity authoritative and project-scoped | `npm test -- autonomyMergeActor.test.js agentNodeService.test.js providerRegistry.test.js providerService.test.js` + `mvn -q -Dtest=RuntimeConfigTest,AgentConfigRoleTest test` |
| NFR5 | Backend | `backend/src/__tests__/autonomyMergeActor.test.js` | per-project daily cap blocks enqueue until window resets; invalid cap fails closed | `npm test -- autonomyMergeActor.test.js` |
| NFR6 | Backend + integration | `backend/src/__tests__/integration/autonomyMerge.test.js`, `backend/src/__tests__/mergeQueueService.test.js`, `backend/src/__tests__/postMergeRollbackService.test.js` | kill switch flip while queued fails the entry before any provider review read or merge; rollback links incident and emits rollback notification/audit | `npm run test:integration -- autonomyMerge.test.js` + `npm test -- mergeQueueService.test.js postMergeRollbackService.test.js` |
| NFR7 | Process | `03` matrix + fg-51 trace API | every requirement traced at reviewed SHA; gate green or scoped waiver | `node planning/check-claims.js --strict` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | PR #563 review | none | Non-blocking notes recorded: daily-cap check-then-enqueue race → `00` D3; queued kill-switch check reordered before the provider review read; Results SHA/Jenkins evidence and Slice 3 closed out. | merged in #563; follow-up fix and closeout in #564 |
| 1 | PR #565 review | none | Non-blocking notes fixed in follow-up PR #566: action errors keep loaded canary/global/policy state; super-admin panel surfaces platform-wide evidence readiness and disables stage advance until complete; unchanged tier omitted from policy saves while blocked; #565 closeout evidence updated. | merged in #565; follow-up fix in #566 |
| 2 | PR #560 review | `prUrl` was not deserialized from the backend's camelCase payload, so the merger cycle skipped real review tickets | Fixed in `d9d6b587` with camelCase `prUrl`/`reviewedSha` mapping plus snake_case aliases and backend-shaped JSON coverage; phase filter added. Non-blocking notes fixed in follow-up PR #568: merger retry cooldown for queued/blocked tickets and explicit backend merger denial route test. | #560 merged `b9c7b179`; follow-up PR #568 |
| 3 | PR #567 review | none | Non-blocking notes recorded: Results row updated with final head `ca361cea`, merge `fb3d49b7`, code `7c73c320` and Jenkins PR-567 #1; branch behind #560 merged cleanly with #560 changes preserved; `05_RUNBOOK.md` added. | merged in #567; closeout PR #569 |
| 4 | Independent D3 review | 2 blocking: retryable queue failure let requestMerge delete the reservation while the entry stayed queued; linked reservation stopped counting when merge_queue became merged before the merged decision existed (and audit failure freed the slot) | Fixed in `9cb8dfd2`: queue request failures reconcile against merge_queue and link queued/merging/merged entries instead of releasing; ambiguous lookup fails closed; active count includes distinct linked queue entries with status merged and no merged decision; unlinked reservations count for the current day; added unit + real-PG tests for retry failure cap overrun and merged-transition gap | Re-reviewed clean: both blocking findings resolved; `verify-local` passed (backend 262 suites / 3595 tests, frontend 89 files / 841 tests, agent 1629 tests/10 skipped); real-PG `integration/autonomyMerge.test.js` 7/7 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-14 | #558 (`66681410`; real-PG test `9333cb54`, merged `b8ff0331`) | backend 223 suites / 3205 tests; lint clean; Jenkins PR-558 #2 (fleet clean cut) / #3 | Migration 085 (056 role checks widened for `merger`, canary storage, decision links), `085_autonomy_canary_rollback.sql`, `apply.js` registration; backend validators/services accept `merger`; real-PG apply/rollback/re-apply test added; Java role parsing delegated to #560 (no merger runtime until it lands). |
| 2026-12-14 | #561 (`f4145de3`, merged `78d90a42`) | backend 224 suites / 3227 tests; frontend 762/77 + typecheck; lint clean; Jenkins PR-561 #2 | Canary rollout stage + super-admin allowlist + human-recorded evidence gate (services, routes, OpenAPI/client); gate decides `auto_approve`/`would_merge` when keys pass and falls back to `human` with `canary_not_enabled` otherwise; canary readiness route includes kill switch; `security_review` is super_admin-only; typed wrappers and contract tests added. |
| 2026-12-14 | #559 (`b6f9dc10`, merged `e21d295b`) | agent 1463 tests, 0 failures; Jenkins PR-559 #2 pass | Spec-pass failure backoff (D15): per-ticket bounded exponential backoff (`spec_pass.backoff` event), backed-off tickets do not consume the single-call poll budget, successful/benign passes clear stale state, malformed-output and expiry/event regressions. |
| 2026-12-14 | #563 (`6eaf8a58`, merged `2295cc70`; review fixes `199e013c`) | backend 225 suites / 3245 tests; frontend 762/77 + typecheck; lint clean; Jenkins PR-563 #4 SUCCESS | Merge path slice: migration 086 `allow` decision; `AutoMergeService` actor separation, per-project fail-closed cap, distinct gate error codes, final-diff re-check, pre-linked queue handoff and decision/queue/merge links; queued kill-switch recheck; rollback incident link; merger-role merge route; gate `allow`/`reviewedSha`/human_approval phase; real-PG integration test. |
| 2026-12-15 | #565 (`cb3087d1`, merged `b3dcb4ef`; code `7b6036ac`) | frontend 77 files / 770 tests; backend 225 suites / 3246 tests; typecheck/lint/build clean; Jenkins PR-565 #1 SUCCESS | Frontend autonomy panels: project canary readiness, evidence gaps, tier gating and super-admin stage/allowlist controls; ticket merger actor, reviewed SHA, queue/merge/revert outcome and `allow` decision. |
| 2026-12-15 | #567 (`ca361cea`, merged `fb3d49b7`; code `7c73c320`) | backend 225 suites / 3255 tests; frontend 77 files / 774 tests; typecheck/lint clean; Jenkins PR-567 #1 SUCCESS | `auto_approve` transition hook: `AutonomyGateService.reviewApprovalGate` + reviewer approval route only transitions canary project tickets on `auto_approve`/`allow` (409 `CANARY_NOT_ENABLED`/`AUTO_APPROVE_BLOCKED` otherwise); human callers and `off`/`shadow` unchanged; OpenAPI/client regenerated. Merged cleanly after #560 (`b9c7b179`), preserving #560 changes. |
| 2026-12-15 | #560 (`d9d6b587`, merged `b9c7b179`) | agent 1483 tests, 0 failures; Jenkins PR-560 #4 pass | Merger agent slice (FR2, Java half FR1/NFR4): `merger` role in `AgentConfig`/`RuntimeConfig`/`StoragePolicy`/`SupervisorMain`, merger runtime declares model/project; `AgentApp` builds only the merge-only `AutoMergeClient`; client pins `POST /git/:ticketId/review/merge` to `expectedHeadSha` and fails closed on every backend block; camelCase `prUrl`/`reviewedSha` ticket parsing; backend-shaped merger-cycle test. |
| 2026-12-18 | #607 (`a05a9c14`, `9cb8dfd2`) | backend targeted suites + lint; migration 094 unit test; real-PG `integration/autonomyMerge.test.js` 7/7 passed (concurrent cap reservation, active queue terminal transition, merged-without-decision gap, retryable queue failure retry cap); migration 094 forward/rollback verified in a rolled-back pilot PostgreSQL transaction | D3 closed: additive `094_autonomy_merge_quota_reservations.sql` + rollback; `AutoMergeService.reserveDailyCap` locks per-project quota, counts merged decisions + active/unreconciled reservations atomically, links reservations to queue entries on success and conservative failure reconciliation, releases only proven pre-enqueue/terminal failures, and preserves template tightening/fail-closed invalid cap behavior. |
| 2026-12-30 | local disposable pilot (no code change) | Live smoke: reviewer runtime 2 spec-review `approve` and assessment effort=5 / risk=5 / confidence=0.97; shadow decision `downgraded`; platform canary evidence gate `ok = true` with all three kinds current; no merge or canary stage enabled | D14 live shadow smoke completed in the local `vibecode-pilot` stack on ticket 12 (project 9 `shadow`): enrolled reviewer runtime ran the real spec-review and estimator passes, recorded a shadow `downgraded` decision as agent actor 2, and a human super_admin recorded append-only platform-wide `shadow_smoke`, `calibration` and `security_review` evidence with future expiry; rollout stage stays `off` and allowlist stays empty. |
| 2026-12-30 | local disposable pilot at master `0a45dd02` (no code change) | Local canary control drill: platform evidence gate `ok = true`; allowlist enabled; global stage `auto_approve`; project 9 policy `auto_approve` with `keysAllowed.auto_approve = true` and `allowed.auto_approve = true`; `auto_merge_low_risk` rejected `409 CANARY_NOT_ENABLED`; global kill switch set and both canary actions blocked; reset verified (`off`/empty allowlist/project `shadow`/kill switches off). Metrics route returned one real shadow `downgraded` decision and calibration rates. | Local `vibecode-pilot` API rebuilt from master `0a45dd02` (migrations through 098) and exercised the canary stage/allowlist/kill-switch/reset controls through the real API; no provider merge was performed, no canary tier remains enabled, and evidence is stored at `~/.vibecode-pilot/fg149-evidence/fg139-canary-control-drill-20261230.json` (mode 0600). |

## D14 live shadow smoke record (2026-12-30)

- **Environment:** local disposable `vibecode-pilot` Compose stack (API and PostgreSQL); project 9 `Vibecode Pilot` on `https://github.com/proundmega/planner-test`, autonomy tier `shadow`, project/global kill switches off.
- **Runtime:** node 1 `pilot-node`, declared reviewer runtime 2 `reviewers-1` with an active project-9 `reviewer` grant and verified provider model `opencode-ete-test1/deepseek-v4.1-flash`. The prior provider key was rotated to the valid local test key and the retired `subq-savant-1.4-free` model (provider 410) was replaced before the smoke; no model credential is stored in repo or evidence.
- **Ticket/spec:** planning ticket 12 `D14 shadow smoke: document pilot verification note`, specification `01_SPEC.md` at revision `2caac3c56023561d56c81589fb54cf36204928e9b239c68ded4fbfaa412af5b1`. An initial revision was reviewed as `request_changes` (README did not exist); the revised spec was approved with one non-blocking warning.
- **Live model passes:** spec review `044388e9-36d1-480f-bede-339ea9875247` (`approve`, reviewer agent 2, model `deepseek-v4.1-flash`); estimator assessment `fad2e716-83e8-4e67-a094-30ba6b9cd8b5` (effort 5, risk 5, confidence 0.97, band `low`, missing-info 0, estimator agent 2/model `deepseek-v4.1-flash`).
- **Shadow decision:** reviewer runtime called `POST /api/v1/tickets/12/autonomy/decide` with `{}`; `autonomy_decisions` row `e89ec88c-f6ad-4a8e-a56c-0888f5f02dca` recorded `mode = shadow`, `decision = downgraded`, actor `agent` 2 linked to the assessment. The ticket is still in planning with no PR/diff/reviewed SHA, so the deterministic gates correctly downgraded it instead of recording `would_merge`.
- **Canary evidence:** human super_admin (user 9) recorded platform-wide append-only records `shadow_smoke` `afc21063-851a-418d-b34b-a4de848c933c`, `calibration` `da1925a4-1344-4201-99f8-7bd43835c5e6` and `security_review` `ddf6da8d-8e42-4dfd-9dd0-047b5fb00d73`, all active with expiry `2027-03-30T14:30:00.000Z`. `GET /api/v1/autonomy/canary-evidence` returned `gate.ok = true`, `missing = []`; project readiness reported `missingEvidence = []`.
- **Safety state:** global rollout stage remains `off`, canary allowlist remains empty, no canary tier, auto-approval, merge request or provider merge was executed, and `security_review` evidence explicitly scopes this to the local disposable pilot pending any production canary decision.
- **Local artifact:** `~/.vibecode-pilot/fg149-evidence/fg139-d14-shadow-smoke-20261230.json` (mode 0600, no secrets).

## Local canary control drill (2026-12-30)

- **Environment:** local disposable `vibecode-pilot` Compose stack (PostgreSQL + API rebuilt from master `0a45dd02`, migrations through 098, local-only `AUTONOMY_GLOBAL_KILL_SWITCH=false` override). Project 9 `Vibecode Pilot` started in `shadow` with the existing platform-wide `shadow_smoke`, `calibration` and `security_review` evidence current.
- **Control sequence:** platform evidence gate `ok = true` -> allowlist project 9 -> global rollout stage `auto_approve` -> project 9 policy mode `auto_approve`; `GET /projects/9/autonomy/canary` returned `keysAllowed.auto_approve = true`, `allowed.auto_approve = true`, `allowed.auto_merge_low_risk = false`. A `PUT` to set `mode = auto_merge_low_risk` was rejected with `409 CANARY_NOT_ENABLED` at the `auto_approve` stage.
- **Kill switch:** setting global `killSwitch = true` caused `GET /projects/9/autonomy/canary` to report `killSwitch = true` and both `allowed.auto_approve` and `allowed.auto_merge_low_risk` as `false`.
- **Rollback/reset:** finally reset global stage to `off`, global kill switch to `false`, project 9 allowlist to empty, and project 9 policy to `shadow`; verified `allowed` both `false` and no canary tier or allowlist remains enabled.
- **Metrics:** `GET /projects/9/autonomy/metrics` returned the existing real shadow decision (`downgraded`, model `deepseek-v4.1-flash`) plus bounded calibration/null merge rates; no provider merge was performed.
- **Artifact:** `~/.vibecode-pilot/fg149-evidence/fg139-canary-control-drill-20261230.json` (mode 0600, no secrets).
