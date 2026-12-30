---
id: "fg-164"
title: "Autonomy Calibration Dashboard UI"
status: in_review
priority: "P2"
effort: "Small"
scope: "Frontend"
template: light
risk: "medium"
created: "2026-12-30"
updated: "2026-12-30"
pr: 650
branch: "feat/fg-164-autonomy-calibration-dashboard"
depends_on: ["fg-52", "fg-156"]
---

# 00 — Autonomy Calibration Dashboard UI (fg-164)

> **Light suite.** Owns status, requirements, assumptions, change impact, gates,
> deferred scope and decisions. Design lives in `03` only when a step needs it.

## Why this ticket exists

`GET /api/v1/projects/:projectId/autonomy/metrics` already returns bounded
outcome counts, calibration rates, filters and breakdowns, and
`ProjectAutonomyPanel.vue` shows a small outcome grid. It has no date/filter
controls, no full calibration-rate display, no tier/template/model/mode
breakdowns and no pending-sample summary, so operators cannot calibrate or
inspect autonomy outcomes from the project panel. This closes the remaining
fg-52 D12 dashboard UI need with a frontend-only extension of the existing
panel.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The project autonomy panel exposes a calibration dashboard with `from`/`to` date inputs, tier/template/model filters, Apply, Reset and Refresh controls. Filters are sent to the existing metrics endpoint as bounded values: valid date range only (client-side rejects inverted or >366-day ranges), enumerated tier/template values only, trimmed model capped at 120 characters, and Refresh reuses the last applied filters. | Component test asserts normalized params passed to `fetchProjectAutonomyMetrics`, Refresh repeats them, Reset clears/reloads unfiltered, invalid ranges show an error without calling the API, and the API client encodes the query string. |
| FR2 | The dashboard renders calibration rates (`sampleVetoRate`, `verificationFailureRate`, `rollbackRate`, `postMergeCiFailureRate`, `queueFailureRate`, auto coverage), existing outcome tiles, a concise pending/resolved audit-sample summary, and sorted bounded decision breakdowns by risk tier, policy template, estimator model and mode (top 8 entries, no raw JSON dump). | Component test asserts all six calibration rates, pending/resolved sample summary, sorted tier/template/mode/model breakdown rows, top-8 cap, and existing outcome tiles stay visible. |
| FR3 | The dashboard shows explicit loading, empty, validation and API-error states while preserving the existing policy, canary and super-admin global controls. | Component/panel tests assert loading, empty and error states, validation error, and existing `projectAutonomyPanel`/`autonomyAudit` behavior remains green. |
| NFR1 | Frontend-only reuse of the existing metrics endpoint/client: no backend, database, auth, OpenAPI or generated-client contract change. Metrics content never dumps raw payload JSON, breakdown labels are bounded and token-like values are redacted, and existing panel behavior/tests stay intact. | No backend/generated files change; token-like breakdown labels are redacted and absent from DOM; existing panel/audit/metrics tests pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The existing `GET /projects/:projectId/autonomy/metrics` endpoint already accepts `from`, `to`, `tier`, `template` and `model` and returns `calibration`, `rates`, `samples`, `merge`, `coverage` and decision breakdown maps. | The UI would need an additive backend contract change and a full-suite template. | Existing `backend/src/services/AutonomyMetricsService.js`, route annotations and `backend/src/__tests__/autonomyMetrics.test.js` already cover these fields and filters. |
| A2 | The existing metrics API client (`fetchProjectAutonomyMetrics`) is authorized through the existing project-access middleware and remains the only network call needed. | A new permission or endpoint would be required. | `frontend/src/api/autonomy.ts` already accepts `AutonomyMetricsParams` and is mocked by existing panel tests. |
| A3 | Existing panel tests and consumers tolerate the outcome widget moving into a child component while keeping the same visible tiles, text and test hooks. | Existing panel regression tests would fail. | `frontend/src/__tests__/projectAutonomyPanel.test.ts` and `autonomyAudit.test.ts` were run against the new child component. |

## Change impact

Frontend-only change. `ProjectAutonomyPanel.vue` delegates the metrics/calibration
section to a new `AutonomyCalibrationDashboard.vue` child and keeps all policy,
canary and global controls unchanged. `frontend/src/api/autonomy.ts` is reused
without contract changes. New Vitest coverage is added in
`frontend/src/__tests__/autonomyCalibrationDashboard.test.ts` and
`frontend/src/__tests__/autonomyMetricsApi.test.ts`. No backend, database,
migration, permission, authentication, agent-boundary, OpenAPI or generated
client artifacts change. Rollback is a frontend revert of the component, panel
wiring and tests.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #650 (bundled with implementation) | ☐ |
| Implementation completed | PR #650 (`223d3d1a`, review fix `c6f6e8b4`) | ☐ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-sample review actions/queue stay in `PortfolioAttentionInbox`; this dashboard shows only a concise pending/resolved summary. | self | UX | none | open |
| D2 | CSV/JSON export or drill-down from breakdown rows | self | Observability | none | open |
| D3 | Learned estimate-vs-actual calibration model | fg-52 D2 | Evaluation | fg-52 | open |

## Decisions needed from the user

*None.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
