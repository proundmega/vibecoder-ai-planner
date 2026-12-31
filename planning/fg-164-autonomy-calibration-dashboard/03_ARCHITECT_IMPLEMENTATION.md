# 03 — Implementation (fg-164)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Calibration dashboard component** — add `AutonomyCalibrationDashboard.vue`
   with bounded filter controls, calibration-rate tiles, sample summary and
   sorted top-8 breakdowns for tier/template/model/mode — verify: targeted
   Vitest component test.
2. **Panel integration** — mount the child from `ProjectAutonomyPanel.vue`
   without changing policy/canary/global controls — verify: existing panel and
   audit tests plus typecheck/build/lint.
3. **API query coverage** — add a focused API-client test for filter query
   encoding — verify: targeted Vitest API test.
4. **Verification and planning docs** — run the local verification suite,
   matrix, planning checks and open an in-review PR.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/components/AutonomyCalibrationDashboard.vue` | CREATE | Bounded date/tier/template/model filters, Apply/Reset/Refresh, calibration rates, sample summary, sorted top-8 breakdowns, explicit loading/empty/error states and label redaction. |
| `frontend/src/components/ProjectAutonomyPanel.vue` | MODIFY | Replace inline metrics markup with the child dashboard; keep policy/canary/global controls; start in loading state so the dashboard mounts once after policy load. |
| `frontend/src/__tests__/autonomyCalibrationDashboard.test.ts` | CREATE | FR1/FR2/FR3/NFR1 component tests for filters, validation, calibration/breakdown rendering, sample summary, loading/empty/error states and token redaction. |
| `frontend/src/__tests__/autonomyMetricsApi.test.ts` | CREATE | FR1 API query-string encoding/omission tests. |
| `planning/fg-164-autonomy-calibration-dashboard/` | CREATE | Light planning suite (00, 03). |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-164 status. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `frontend/src/__tests__/autonomyCalibrationDashboard.test.ts`, `frontend/src/__tests__/autonomyMetricsApi.test.ts` | FR1 applies bounded date/tier/template/model filters and resets them; FR1 rejects invalid or oversized date ranges before calling the API; FR1 encodes date, tier, template and model filters into the metrics query; FR1 omits the query string when no filters are supplied | `cd frontend && npx vitest run src/__tests__/autonomyCalibrationDashboard.test.ts src/__tests__/autonomyMetricsApi.test.ts` |
| FR2 | Frontend unit | `frontend/src/__tests__/autonomyCalibrationDashboard.test.ts` | FR2 renders calibration rates and pending audit sample summary; FR2 renders bounded sorted breakdowns by tier, template, model and mode | `cd frontend && npx vitest run src/__tests__/autonomyCalibrationDashboard.test.ts` |
| FR3 | Frontend unit/regression | `frontend/src/__tests__/autonomyCalibrationDashboard.test.ts`, `frontend/src/__tests__/projectAutonomyPanel.test.ts`, `frontend/src/__tests__/autonomyAudit.test.ts` | FR3 shows loading, empty, and API error states explicitly; existing policy/canary/global and outcome metrics tests remain green | `cd frontend && npx vitest run src/__tests__/autonomyCalibrationDashboard.test.ts src/__tests__/projectAutonomyPanel.test.ts src/__tests__/autonomyAudit.test.ts` |
| NFR1 | Frontend unit/regression | `frontend/src/__tests__/autonomyCalibrationDashboard.test.ts`, `frontend/src/__tests__/autonomyAudit.test.ts`, `frontend/src/__tests__/projectAutonomyPanel.test.ts` | NFR1 redacts token-like breakdown labels and never dumps raw payload JSON; existing panel/audit tests stay green and no backend/generated files change | `cd frontend && npx vitest run src/__tests__/autonomyCalibrationDashboard.test.ts src/__tests__/autonomyAudit.test.ts src/__tests__/projectAutonomyPanel.test.ts` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | Independent read-only review at `4caa1b70` | none blocking; non-blocking: one-sided date validation, duplicate redacted breakdown labels, alert semantics, matrix test-name wording | Fixed in follow-up commit: validate single-bound `from` against current time, merge post-redaction breakdown counts, add `role=alert`/`status`, align matrix names and checkboxes | pending re-review |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `223d3d1a` | `bash scripts/verify-local.sh` passed (backend 293 suites / 3922 tests; frontend 96 files / 916 tests, coverage 92.46% statements; contract 45; agent 1773 tests with 10 skipped); `node planning/verify-matrix.js --suite fg-164` 4/4 passed; targeted frontend tests 29 passed; planning checks passed | PR #650 in review; tests passed |
| 2026-12-30 | `c6f6e8b4` | Review non-blocking fixes: frontend targeted tests 29/29, typecheck and lint passed, verify-matrix fg-164 4/4, planning checks passed | PR #650 review fixes; tests passed |
