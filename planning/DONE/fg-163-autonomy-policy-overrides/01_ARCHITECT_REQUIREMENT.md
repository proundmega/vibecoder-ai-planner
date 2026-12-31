# 01 — Requirement (fg-163)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

`project_autonomy_policies` already stores `max_effort`, `max_risk`,
`min_confidence`, `additional_required_gates`, `max_review_rounds`,
`max_auto_merges_per_day`, `require_tests`, `max_files` and `max_changed_lines`,
but `AutonomyPolicyService.mergePolicy()` rejects all of them as deferred to D10
and `validators/autonomy.js` rejects them at the API boundary. The settings UI
shows no controls for them. Project owners therefore cannot configure bounded
autonomy thresholds, extra required checks or daily quotas.

## Goals

1. Accept, validate, persist and audit bounded per-project policy overrides
   using the existing migration-084 columns and append-only policy audit.
2. Enforce the overrides in deterministic gates and risk-template
   classification without weakening any baseline, mandatory gate or enabled
   template cap.
3. Expose the overrides in the project autonomy settings panel with
   changed-only saves and existing error handling.

## Non-goals

- New database migrations or policy inheritance (fg-52 D5 remains there).
- Removing or weakening the fixed security baseline or mandatory gates.
- Rollout/canary, dashboard or calibration work owned by fg-52 D9/D12/D2.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Migration 084 columns and CHECK bounds already match the intended override ranges. | A new migration or wider/narrower validation would be needed. | Migration 084 column definitions; `autonomyPolicy` persistence tests. | validated |
| A2 | Provider and Jenkins check evidence exposes a normalized check name and state (`name`/`context`, `state`) for named required gates. | Additional required gates would fail closed for valid green checks. | `AutonomyGateService.collectEvidence` and gate tests. | validated |
| A3 | Existing API/UI callers that omit the new fields remain valid and unchanged. | Existing policy saves could regress or overwrite defaults. | Service merge defaults and existing frontend panel tests. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The project autonomy policy update API and service accept bounded values for `maxEffort` (0–100), `maxRisk` (0–100), `minConfidence` (0–1), `maxReviewRounds` (0–20), `maxAutoMergesPerDay` (0–1000), `requireTests` (boolean), `maxFiles` (1–1000), `maxChangedLines` (1–100000) and additive `additionalRequiredGates` (non-empty, ≤200 chars, ≤100 entries), merge them with existing policy defaults, persist them, and record the full previous/next policy in the audit trail. Invalid or out-of-range values return 400 without calling the service. | Route, policy-merge and persistence tests cover valid overrides, all bounds, dedupe, invalid values and audit snapshots. |
| FR2 | Deterministic gates and template risk classification enforce the overrides: thresholds downgrade on breach; `requireTests=false` permits missing test changes while deleted tests still block; each additional required gate must appear as a successful named check; `maxReviewRounds` bounds spec-review rounds; `maxAutoMergesPerDay` remains the daily auto-merge quota. | Gate, risk-classification and spec-review tests prove each enforcement path and the allowed exceptions. |
| FR3 | The project autonomy panel loads and displays saved overrides, edits thresholds/quotas/requireTests/additive gates, and saves only fields that changed while retaining existing tier/kill-switch/template behavior and error display. | Vitest component test asserts loaded values, payload for changed overrides, unchanged-field omission and API error visibility. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Per-project overrides cannot weaken security: the fixed baseline remains immutable, mandatory CI/test gates remain enforced, `requireTests=false` never permits deleting tests, and enabled risk templates keep enforcing their own caps/actions even when project thresholds are more permissive. Existing default-off/shadow behavior and policy audit remain unchanged. | Gate/risk/policy regression tests show template caps win over permissive project values, deleted tests block, required gates remain additive, and existing policy/frontend suites stay green. |

## In scope

- Backend validator, policy merge, gate enforcement, risk classification and
  unchanged route/service persistence/audit.
- Frontend autonomy API types and project settings panel controls/tests.
- Planning suite and index/deferred reconciliation.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Existing `PUT /api/v1/projects/:projectId/autonomy-policy` accepts new optional body fields; response already includes them. | `backend/src/api/autonomy.js`, `backend/src/validators/autonomy.js` |
| Database/migrations | None; existing migration 084 columns/CHECK constraints are used. | `backend/src/migrations/084_autonomy_policy.sql` |
| Frontend | Project autonomy panel adds override inputs and API update types. | `frontend/src/components/ProjectAutonomyPanel.vue`, `frontend/src/api/autonomy.ts` |
| Agent/harness | None; agents consume backend decisions/checks unchanged. | `agent/` unaffected |
| Permissions/auth | Unchanged; same project-update permission and project-membership check. | `backend/src/api/autonomy.js` |
| Background jobs/external calls | None; spec-review round check and merge quota consume stored policy. | `SpecReviewService`, `AutoMergeService` |
| Downstream tickets | Closes fg-52 D10; fg-163 D1 keeps the audit diff viewer/dashboard deferred. | `planning/DONE/fg-52-spec-review-auto-merge/00_ARCHITECT_CHECKLIST.md` |
| Rollback | Revert the code/tests/docs commit; existing stored policy values simply stop being editable/enforced by the reverted code paths. | git revert; no migration rollback needed |

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Audit diff viewer and rollout dashboard — see `00` D1.

## Dependencies

- Depends on: fg-52 (policy/audit/gates), fg-139 (auto-merge quota),
  fg-156 (risk templates).
- Blocks: none.
