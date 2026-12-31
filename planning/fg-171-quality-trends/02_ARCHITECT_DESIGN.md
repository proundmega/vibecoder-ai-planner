# 02 — Design (fg-171)

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | yes | `backend/src/api/eval.js`, `backend/src/services/EvalService.js`, `backend/src/api/qa.js`, `backend/src/services/QaVerificationService.js`, `backend/src/api/autonomy.js` | Eval trends/report and QA ticket read exist, but no combined project quality-trends read; judge outcomes live only in run errors |
| Database table/column | yes | `backend/src/migrations/087_eval_harness.sql` (`eval_runs`/`eval_tasks`), `045_harness_runs.sql` (`harness_runs.error`), `051_harness_events.sql`, `097_qa_verifications.sql` (`qa_verifications`) | No schema change needed; read aggregation missing |
| Frontend API client | partly | `frontend/src/api/qa.ts`, `frontend/src/api/generated/services/EvalService.ts`, `frontend/src/api/harnessObservability.ts` | No typed quality trends client or eval report detail wrapper |
| Frontend view/component/route | no | `frontend/src/views/`, `frontend/src/router/index.ts`, `frontend/src/App.vue`, `frontend/src/views/ProjectDetail.vue` | No quality trends/evaluations view, route, nav or quick link |
| Agent code | yes | `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` (`runGoalJudgeLoop` failure messages), `agent/src/main/java/com/vibecode/agent/eval/ReviewerCalibration.java` | No stored complete/score/issue-category judge data; no agent change in scope |

**Key insight:** extend backend + frontend only; aggregate existing
`eval_runs`, `harness_runs` and `qa_verifications` and reuse the existing eval
run detail report endpoint. No new storage, model calls or agent events.

## Design summary

- **Backend:** new `QualityTrendsService.getProjectTrends(projectId, { from, to, days, limit, profileId })`
  validates bounded inputs, checks the project exists, then runs parallel
  bounded read-only queries. Each data query goes through `safeQuery`, which
  maps PostgreSQL undefined-table (`42P01` / `relation ... does not exist`) to
  an unavailable empty section while rethrowing all other errors. Response
  sections:
  - `evaluation`: counts/averages from `eval_runs`, latest + bounded recent
    runs and chronological trend (no metadata/configHash exposure).
  - `calibration`: `eval_runs kind='calibration'` runs and strict extraction of
    optional structured `metadata.calibration` (verdict/findings
    precision/recall/F1/accuracy and sample counts); missing metrics stay null.
  - `judge`: parses existing bounded `harness_runs.error` rows matching
    `Goal judge` into incomplete/failed outcomes, phase count, missing/failure
    reasons and per-day trend. `complete` and score are explicitly `null`/not
    recorded; no fabricated values or model calls.
  - `qa`: grouped counts from `qa_verifications` for totals/status/verdicts,
    pass/partial/fail/error rates (null on empty denominator), by profile,
    by ticket (top 20 latest) and by UTC day, optionally filtered by project
    `profileId`.
- **API:** additive `GET /api/v1/projects/:projectId/quality/trends` mounted
  before generic `/projects` routes; JWT only with operator role,
  `DASHBOARD_READ`, and project membership (super_admin allowed). OpenAPI JSDoc
  regenerates spec/client. Frontend validator adds `QualityTrends` schema.
- **Frontend:** `QualityTrends.vue` (top-level `/quality` and project child
  `/projects/:id/quality`) uses typed `qualityTrends.ts` client, project and
  window selects, auth-gated rendering (`DASHBOARD_READ` or super_admin), and
  reuses `/eval/runs/:id` for report summary/task detail. All displayed labels
  pass through a client-side redaction/truncation helper; unknown fields and
  raw JSON/markdown dumps are never rendered.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · Read-only aggregation over existing tables in one bounded endpoint | No migrations, one load, missing-table safe, honest nulls | New read query per table | chosen |
| B · New materialized quality tables | Faster large windows | Duplicate source of truth, backfill/migration risk | rejected because existing reads fit bounded windows |
| C · Agent emits new judge score/category events now | Richer judge trend | Changes agent/model boundaries and needs new event contract | rejected; recorded as `00` D1/D4 |
| D · Add charting library dependency | Prettier charts | New dependency/coverage risk; existing app uses tables/cards | rejected; `00` D3 |
| E · Global cross-project endpoint/selector | Platform overview | New super_admin-only contract outside project-scoped auth | rejected; `00` D2 |

## Data model & migrations

*No database changes.* Queries read existing `eval_runs`, `harness_runs` and
`qa_verifications`; missing tables are tolerated as empty/not-instrumented
sections. No migration/rollback/backfill.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/projects/:projectId/quality/trends` | Operator JWT with `DASHBOARD_READ` + project membership or `super_admin` | Query: `from?`, `to?` ISO date-time; `days?` 1–366 default 30; `limit?` 1–100 default 50; `profileId?` UUID | `{ success: true, data: { projectId, generatedAt, range, filters, evaluation, calibration, judge, qa } }`; labels/reasons bounded/redacted | 400 invalid/out-of-range query, 401 missing/invalid token, 403 non-operator/non-member/missing permission, 404 project not found |

Existing `GET /api/v1/projects/:projectId/eval/runs/:id` unchanged and reused
for report summary/tasks; `GET /eval/trends` remains unchanged.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Missing table on older deployment | `qa_verifications`/`eval_runs`/`harness_runs` relation absent (42P01) | `safeQuery` matches code/message | Section returns `tableAvailable/instrumented=false` and empty/null values; service missing-table tests | Upgrade/run migrations or ignore unavailable section |
| Empty window / no verdicts | No rows or all rows queued without verdict | Zero counts/null denominators | Rates null, arrays empty, explicit UI empty states; empty tests | Widen window or run eval/QA |
| Unexpected DB/connection error | DB outage or permission error | `safeQuery` rethrows non-42P01 | Route error handler 500; not masked as empty; no fake green | Check backend/DB health and retry |
| Malformed/bad query bounds | `days>366`, `limit>100`, bad date/UUID, reversed range | Joi + service validation | 400 validation before DB; bounds tests | Fix query params/UI values |
| Secret-shaped stored label/reason | Legacy/test row contains token/password in keys/errors/metadata | Redaction tests with sentinel | Backend `redactText` + truncation, metadata allowlist; frontend `display()` pattern redaction and no unknown-field rendering | Rotate leaked credential if real |
| Judge complete/score confusion | Operator expects complete trend | Response `complete: null`, score null, UI note/not-recorded | Explicit null contract + tests; issue-category scoring deferred `00` D1 | Use existing failure/missing signals; wait for D1 |
| Cross-project data leak | Wrong project id or non-member access | Membership middleware + project_id filters | 403/404 route tests and query-param assertions; super_admin explicit | Investigate auth audit if observed |
| Slow query / large window | 366-day window, many rows | Row/group limits, aggregate SQL | Independent aggregate queries, trend/day/profile/ticket caps, limit ≤100; index-backed project/time predicates | Narrow window or add index follow-up if needed |

## Security considerations

- **Authentication:** JWT only; agent API keys are rejected by `verifyToken`
  and explicit `req.agent` guard. No anonymous access.
- **Authorization:** Operator roles (`super_admin`, `project_admin`, `member`)
  with `DASHBOARD_READ`; non-super_admin must be project owner/member; missing
  project 404. Service checks project existence and binds `project_id` as the
  first parameter for every data query. Frontend hides the view/nav without
  `DASHBOARD_READ` (super_admin bypass).
- **Input validation:** Joi query schema (`from`/`to` ISO, `days` 1–366,
  `limit` 1–100, `profileId` UUID) plus service validation (reversed/overlong
  range, limit, UUID).
- **Secrets/data exposure:** Response excludes eval metadata/configHash, QA
  summaries/evidence, prompts and raw judge model output except bounded,
  redacted missing/failure reasons derived from already-redacted run errors.
  Backend re-redacts labels/reasons with `redactText` and caps length; frontend
  defensively redacts token-shaped strings and renders only known fields (no
  raw JSON/markdown dump, no `v-html`).
- **Audit/abuse:** Read-only GET; no writes or external calls. Existing auth/rate
  limiting applies; bounded query work per request.

## Performance

- Expected load: operator dashboard refresh per project; parallel bounded
  aggregate queries over indexed `project_id`/time predicates (eval_runs
  project/finished index; qa_verifications project/time via ticket/queue
  indexes; harness_runs project/started index).
- Pagination/bounds: eval/calibration run rows ≤ `limit` (max 100); QA group
  rows ≤ 2000, trend rows ≤ 4000, ticket rows ≤ 500 then top 20 tickets/profiles;
  judge rows ≤ 1000 and top 10 reasons; max window 366 days.
- Missing-table checks avoid schema-dependent SQL features; no N+1 queries.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Calibration metadata shape varies by producer | Metrics shown as missing | Strict allowlist extraction; null when absent; documented in `00` D3 |
| Judge failure text freeform | Unbounded/sensitive reason display | Regex classification + redact/truncate + top 10 counts |
| QA rates with no verdict rows | Division by zero / misleading 0% | Null rates with empty-state UI and tests |
| Large projects | Slow dashboard | SQL grouping, caps, bounded date window; no raw row scans to client |
| Existing suites touched indirectly by validator fix | Regression | Added nullable-object support; ran api-contract and full frontend/backend suites |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Authorization/scoping | new project read endpoint could leak cross-project data | `backend/src/api/quality.js` middleware; `qualityRoutes.test.js` member/non-member/agent/super_admin cases |
| Redaction/token safety | labels/reasons/metadata from untrusted rows | sentinel tests in `qualityTrendsService.test.js`, `qualityTrendsView.test.ts`; verify no metadata/summary leakage |
| Missing-table/error behavior | masking real DB failure vs safe older deploy | `safeQuery` only 42P01; tests + code review |
| No fabricated judge data | complete/score absent today | `judge.verdicts.complete === null`, null score; UI note; `00` D1 |
| Contract drift | OpenAPI/generated client/validator | `check-generated-api.sh`, `api-contract.test.ts` |

## Rollout

1. Deploy backend route additive; no migration. Existing eval/QA flows keep
   working unchanged.
2. Deploy frontend view/nav; users with `DASHBOARD_READ` can open `/quality` or
   the project Quality Trends quick link; missing tables show not-instrumented.
3. Rollback: revert the PR/commit; no DB state or feature flag to unwind.
