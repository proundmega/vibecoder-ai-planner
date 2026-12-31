# 02 — Design (fg-173)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | Yes, partial | `backend/src/api/work.js`, `backend/src/services/WorkPlanService.js`, `backend/src/services/WorkIntegrationService.js` | Ticket/project status/plans/tasks/handoffs and approval POSTs exist; no bounded approvals-history GET, integration plan status does not expose the pending approval head/hits, and the `work.approval_required` integration event omitted bounded hits. |
| Database table/column | Yes | `backend/src/migrations/098_work_orchestration.sql`, `051_harness_events.sql` | `work_task_approvals` and `harness_events` (with ticket/type/created indexes) already support bounded reads; no migration needed. |
| Frontend API client | Partial | `frontend/src/api/generated/services/WorkService.ts`, `frontend/src/api/validator.ts` | Generated methods return `any` and several existing JSDoc methods lack path params; no typed domain wrapper or approval validator. |
| Frontend view/component/route | Yes, generic panels | `frontend/src/views/TicketDetail.vue`, `ProjectDetail.vue`, `frontend/src/router/index.ts` | No work operations panel/view/route; no TicketDetail/ProjectDetail entry for work operations. |
| Agent code | No change needed | `agent/` | Task-mode execution and handoffs already emit bounded contracts; no agent UI dependency. |

**Key insight:** backend read first: add one bounded approvals read route and
one bounded status field, then build typed allowlist wrappers and a
read-and-approve Vue surface around existing fg-40 contracts.

## Design summary

Backend: add `WorkPlanService.listApprovalsForTicket(ticketId, { limit, taskId })`
with bounded `limit` (max 200), optional UUID `taskId`, explicit column list and
newest-first ordering. Add `GET /tickets/:ticketId/work/approvals` with
`verifyToken`, `requireAnyPermission('PROJECT_READ', 'TICKET_READ')`,
`approvalsQuerySchema` Joi query validation and the existing `projectForTicket`
+ `assertHumanProject` membership check. Extend `getStatus` with
`pendingApproval` only when the plan is `integrating` with
`INTEGRATION_APPROVAL_REQUIRED`: the integration producer includes bounded
sanitized `hits` (max 50; path 512 / category 64 chars) in its
`work.approval_required` event, and status reads the latest scoped event for
that ticket/plan and returns only `{ scopeType, headSha, hits }` (bounded
path/category strings). Add the bounded `WorkApproval` OpenAPI schema and
approval response reference, then regenerate spec/client.

Frontend: create `frontend/src/api/work.ts` using the existing native-fetch
client wrappers; map raw snake_case rows and validated handoff payloads into
camelCase display objects, allowlisting only fields needed by the UI (no raw
graph, planRef object, task descriptions/commands, payload extras, prompts or
args). `WorkOperationsPanel.vue` renders the ticket surface: enabled/disabled
banner, plan versions and active plan summary/errors, task cards with roles,
runtime roles, dependencies, scopes, attempts, checks and errors, integration
evidence (head, branch, http(s)-only PR link, verification checks, paths,
review error), handoff findings/verification/decisions/risks/questions and
approval history. It shows loading/empty/error/truncated notes and offers
plan/task/integration approval forms only when the orchestration is enabled and
the caller passes `canApprove` (computed from `TICKET_UPDATE`/`PROJECT_UPDATE`
or super-admin in the host views). Task approvals require a rationale; awaiting
head approvals require a valid SHA (prefilled from the latest handoff); plan
rejections require a rationale; integration approvals require a valid head SHA
and rationale and their form is shown only for the latest plan when the status
response carries an event-derived `pendingApproval` (task-head escalations
without an integration event show a distinct notice pointing at task approval
instead, and stale integration head SHAs are cleared on plan switch/reload);
actor context comes from the auth store. Actions call only the existing human
approval endpoints and reload on success; API errors remain visible. The host views link to the new project `/projects/:id/work` route
(`ProjectWork.vue`), which lists bounded project plans with ticket and PR links.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Use generated `WorkService` directly in components | No wrapper code | Methods return `any`, some existing route signatures omit path params, and raw payloads would leak hidden keys into UI state | Rejected; typed allowlist wrappers match other frontend modules and enforce secret-free mapping |
| Embed everything only in `TicketDetail` | Smallest route change | No project-level work overview/navigation entry; requirement asks project/ticket surface | Rejected; add project route + links and reuse the ticket panel |
| Add plan editor/create/revise/cancel and task graph canvas | More complete UI | Scope/complexity risk and fg-40 D3 explicitly deferred graph editor; write flows already exist via API | Rejected; bounded read-and-approve slice; editor remains `00` D1 |
| Add a migration/table for approval reads | Could cache counts | Existing table/indexes already cover bounded reads | Rejected; no migration |

## Data model & migrations

No migration. Reads use existing `work_task_approvals` (indexed by
`ticket_id`/`scope_type`/`created_at`) and `harness_events` (indexed by
`ticket_id`/`created_at`, `type`/`created_at`) tables and the fg-40 schema.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/tickets/:ticketId/work/approvals` | Human JWT, `PROJECT_READ` or `TICKET_READ`, project member/super-admin | Query `limit` 1–200, optional `taskId` UUID | `{ success, data: WorkApproval[] }` newest-first, 14 allowlisted columns | 400 validation / bad ticket id, 401 missing/invalid/agent auth, 403 non-member, 404 ticket |
| GET | `/api/v1/tickets/:ticketId/work/status` | Existing `verifyTokenOrAgent` + runtime grant + human membership | none | Existing `{ enabled, plan, tasks, summary }` plus `pendingApproval: { scopeType, headSha, hits } \| null` | Existing route errors; pending approval lookup falls back to `null` |

Existing approval write routes (`POST .../plans/:planId/approve|reject`,
`POST .../tasks/:taskId/approvals`, `POST .../integration/approvals`) keep
their current contracts; UI validates rationale/head locally only as UX and
still relies on backend validation/authorization.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Non-member or agent reads approval history | Missing membership/agent key | 403/401 route tests | `workRoutes.test.js` membership/agent tests | Authenticate as human project member |
| Invalid/oversized approval query | `limit` >200 or invalid `taskId` | 400 from Joi | Route validation test; service rejects bad UUID | Fix query |
| Approvals status read fails | Backend/DB error | UI error state with Retry; plan state not cleared | Component error test; load guards late responses | Retry / inspect backend |
| Pending integration head missing/tampered | Event missing or malformed payload | `getPendingIntegrationApproval` returns null / filters invalid SHA; UI gates the form on `pendingApproval` and distinguishes task-head escalation | Service/producer tests for bounded hits, task-head no-event case and UI form gating; missing/malformed head SHA still requires manual valid-SHA entry when an event is pending | Refresh/re-run integration or approve the awaiting task; read integration head and enter exact SHA when `pendingApproval` exists |
| UI tries approval while disabled or unauthorized | Flag off or missing update permission | `canAct` false; buttons hidden/disabled; backend still rejects | Component default-off/permission tests; backend disabled/authorization tests | Enable orchestration / ask project admin |
| Empty rationale or invalid SHA | Missing/typo input | Client-side validation error, no API call | Component tests assert no call and visible error | Correct rationale/head |
| Backend rejects approval | Disabled flag, conflict, non-member, stale head | API error surfaced in `work-action-error`; plan remains | Component API-error test; backend route tests | Refresh, review state and retry |
| List bounds reached | >20 plans / >=100 handoffs/approvals returned | Truncated notes render | Component/API truncation tests | Narrow via task filter/API |
| Hidden payload/secret rendered | Raw graph/payload fields mapped into UI | Allowlist mapper drops unknown keys | Secret-sentinel mapping test; no raw payload rendering | Fix mapper/test |

## Security considerations

- Authentication: human JWT on the new approvals read route; existing
  `verifyTokenOrAgent` + runtime grants on existing work reads are unchanged.
- Authorization: new read requires `PROJECT_READ` or `TICKET_READ` plus
  `assertHumanProject` project membership/super-admin; UI never replaces
  backend permission checks, and approval actions remain gated by
  `TICKET_UPDATE`/`PROJECT_UPDATE` + membership server-side.
- Input validation: query Joi schema bounds `limit` and UUID `taskId`; service
  re-validates UUID and clamps limit.
- Secrets/data exposure: wrapper maps only allowlisted fields; raw graph,
  descriptions, commands, handoff extras, prompt/args/secret sentinels are
  dropped; PR links only rendered for http(s) URLs; no `v-html`; handoff
  service already validates/redacts payloads. Approval/status responses expose
  bounded actor ids, reasons, SHAs, checksums and paths only.
- Audit: approval writes continue using existing fg-40 append-only
  `work_task_approvals` and `work.*` harness events; the integration
  `work.approval_required` payload adds only bounded path/category hits (no raw
  commands, prompts or secrets).
- Default-off/gates: `WORK_ORCHESTRATION_ENABLED=false` behavior unchanged,
  UI shows disabled banner and disables actions; review/merge/autonomy gates
  untouched; no schema migration.

## Performance

- Expected load: low-frequency operator reads of one ticket/project.
- Query/index risks: approvals query uses the existing ticket/created index and
  LIMIT <=200; pending approval event lookup uses ticket/type/created indexes
  and LIMIT 1.
- Pagination: bounded limits and UI truncation notes for plans (20 ticket/50
  project) and handoffs/approvals (100); no unbounded queries.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Large handoff/approval lists | Slow render | Backend caps and UI truncation notes; render only bounded paths/findings/checks |
| Declared-scope approval before claim has no head SHA | UI might require SHA incorrectly | Awaiting-head tasks require SHA; pending/ready/blocked tasks allow optional SHA and send no attempt/head |
| Plan versions begin at 1; historical version selected | Actions could target wrong plan | Active plan id drives all action payloads; selecting version fetches its detail |
| Late response after ticket change | Stale data rendered | Load sequence guard in panel/view; watchers reset and reload |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| New read route authorization/validation | Exposes approval actors/reasons/SHAs | `backend/src/__tests__/workRoutes.test.js` fg-173 test; `backend/src/api/work.js` route |
| Secret-free mapping | Handoff payloads/plan graphs may contain extra keys | `frontend/src/__tests__/workApi.test.ts` allowlist/secret-sentinel assertions |
| Approval payload/binding | Wrong decision/head could mislead backend gate | `frontend/src/__tests__/workOperationsPanel.test.ts` payload/validation tests; backend route tests |
| Default-off/permission gating | UI must not imply enabled/writable when off/unauthorized | Component/view default-off/permission tests |
| Generated contract sync | New schema/route changes spec/client | `bash scripts/check-generated-api.sh`; api-contract tests |

## Rollout

1. Deploy additive backend route/status field and frontend panel/view with no
   flag change; orchestration remains `WORK_ORCHESTRATION_ENABLED=false` by
   default and the UI shows the disabled read-only state.
2. Rollback: revert the additive route/UI/docs commit; no migration rollback
   needed and fg-40 taskless/default-off behavior remains unchanged.
