# 02 — Design (fg-163)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | Yes | `backend/src/api/autonomy.js`, `backend/src/services/AutonomyPolicyService.js` | `mergePolicy` rejected threshold/gate/quota fields via `DEFERRED_FIELDS`; route validator omitted them. |
| Database table/column | Yes | `backend/src/migrations/084_autonomy_policy.sql` | Columns and CHECK bounds already exist; no migration needed. |
| Gate/risk enforcement | Yes | `backend/src/services/AutonomyGateService.js`, `AutonomyRiskService.js`, `SpecReviewService.js`, `AutoMergeService.js` | Gate read stored policy thresholds/quotas; `requireTests` ignored, required gates not checked, spec-round/quota already read stored values. |
| Frontend API client | Yes | `frontend/src/api/autonomy.ts` | `AutonomyPolicy` had fields; `AutonomyPolicyUpdate` omitted them. |
| Frontend view/component/route | Yes | `frontend/src/components/ProjectAutonomyPanel.vue` | Policy form had no override controls and told users overrides were deferred. |
| Agent code | No | `agent/` checked | No agent-side contract change. |

**Key insight:** Backend-first extension of the existing fg-52 policy engine; the
DB schema, normalize/audit layers, quota check and spec-round check already
exist.

## Design summary

Extend `mergePolicy` and the Joi body schema to accept the existing policy
columns with the same bounds as migration 084. Keep `additionalRequiredGates`
additive and dedupe case-insensitively while preserving the first spelling.
The gate check evaluates each required gate name against normalized
`name`/`context` values from provider/Jenkins check evidence and requires every
matching check to have `state === 'success'` (a missing name or any non-success
match downgrades). Optional Jenkins checks are included in that evidence list so
a project can require them by name, while only required Jenkins checks affect
the aggregate CI state. `requireTests` defaults to `true`, and only skips the
missing-test-change reason when explicitly false; deleted tests always block.
Thresholds continue to be enforced by the deterministic gate, while an enabled
template is still evaluated by `AutonomyRiskService` so the effective limit is
the stricter of the project policy and template caps.

On the frontend, the panel initializes controls from the loaded policy, tracks
original values, and sends only changed numeric/boolean fields plus the gate
list when its content changes. Existing tier and template behavior is kept,
including omitting an unchanged tier to avoid re-triggering the canary gate.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Enforce overrides only in `AutonomyRiskService` | Single risk path | Template-disabled projects and non-template gates would not honor thresholds. | Rejected; gate remains authoritative for project thresholds/required gates. |
| Reject project thresholds more permissive than an enabled template at save time | Early feedback | Template availability/action depends on gate context; could block valid tightening/saving while a template is toggled. | Rejected; gate computes effective stricter bounds and downgrades. |
| Replace project thresholds with template limits when enabled | Simple | Would silently ignore explicit project settings and existing stored policy values. | Rejected; both checks run and stricter wins. |

## Data model & migrations

No migration. Existing columns in `backend/src/migrations/084_autonomy_policy.sql`:
`max_effort`, `max_risk`, `min_confidence`, `additional_required_gates`,
`max_review_rounds`, `max_auto_merges_per_day`, `require_tests`, `max_files`,
`max_changed_lines`. Service normalization and `autonomy_policy_changes`
previous/new JSON snapshots already include them.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| PUT | `/api/v1/projects/:projectId/autonomy-policy` | JWT with `PROJECT_UPDATE` plus project membership (or super_admin) | Existing fields plus optional bounded override fields, additive gate array, `reason` | `{ success: true, data: policy }` including overrides | 400 validation/merge, 403 permission/membership, 404 project, 409 canary/rollout |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Out-of-range/invalid override | API or direct service patch | Joi/merge throws `ValidationError`; route returns 400 | Route and policy merge tests cover all bounds and types | Correct request and retry |
| Required gate evidence missing or failing | Provider/Jenkins check absent, pending or failure | Gate returns `required_gate_missing` / `required_gate_failed` | Gate tests for allowed, failed and missing named checks | Fix CI or adjust gate names |
| Project override tries to bypass tests/baseline/template | `requireTests=false`, permissive thresholds, template enabled | Deleted-test reason remains; fixed baseline/template classification still run | Gate/risk tests assert stricter template caps and deleted-test block | Investigate policy change audit; revert via policy update |
| Invalid stored policy row | Manual DB edit/legacy data | Merge/normalize defaults or gate rejects invalid values | Existing normalize/merge tests | Correct policy through audited update |

## Security considerations

- Authentication/authorization: unchanged; project update permission is required
  and membership is checked before validation/service calls.
- Input validation: Joi validates every new field and service re-validates with
  identical numeric bounds, booleans, gate length/count and type limits; the
  service still strips/dedupes gates and normalizes paths.
- Fixed baseline and mandatory gates: untouched; additional gates are additive
  and cannot remove baseline or mandatory CI checks.
- Template interaction: enabled template caps/actions remain enforced in
  `AutonomyRiskService`; more permissive project thresholds cannot relax them.
- Audit: existing append-only `autonomy_policy_changes` row stores full
  previous/next snapshots including new fields.
- Data exposure: no secrets/PII; error messages name the field/bound only.

## Performance

- Expected load: low-frequency admin policy updates and per-decision gate
  evaluation. Required-gate lookup is O(n) over already-fetched checks.
- Query/index risks: none; existing single-row policy reads and inserts.
- Pagination: n/a.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| `requireTests=false` hides missing tests | Missing test coverage on a change | Explicit owner setting; deleted tests still block; audit records change. |
| Gate names case/duplicates | Duplicate or conflicting entries | Dedupe case-insensitively in service; lowercase matching in gate. |
| UI sends every field and triggers canary errors | Saving unrelated fields fails | Changed-only payload; unchanged mode/template/tier fields omitted. |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Gate + template interaction | Overrides must not weaken template caps or baseline | `backend/src/__tests__/autonomyGate.test.js` new template tests |
| Required gate matching | Check evidence shapes vary | `AutonomyGateService` `required_gate_missing`/`required_gate_failed` tests |
| `requireTests` bypass | Could permit deleting tests | Gate/risk tests with `testsDeleted: true` |
| Validator/service bounds | DB CHECK mismatch could cause 500s | `autonomyRoutes` invalid-value test and `autonomyPolicy` bound tests |
| Frontend changed-only payload | Unchanged fields could reset defaults | `projectAutonomyPanel` payload assertions |

## Rollout

1. Deploy backend validation/enforcement with existing columns; frontend panel
   exposes controls. Defaults remain unchanged and no canary/rollout stage is
   advanced.
2. Rollback: revert the change; stored override values remain in the DB but are
   rejected by the old API validator/merge and ignored where previously unused.
