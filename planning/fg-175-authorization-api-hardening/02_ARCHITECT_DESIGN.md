# 02 — Design (fg-175)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Project read service | Yes | `backend/src/services/ProjectService.js`, `ProjectAccessService.js` | `getOne(id, _userId)` ignored the caller; access helper existed for newer routes. |
| Ticket read service/model | Yes | `backend/src/services/TicketService.js`, `backend/src/models/ticket.js` | `findByProject`/`findArchivedByProject` ignored `_uid`; `findByStatus` SQL was unscoped and status/backlog/detail reads had no membership gate. |
| Project/ticket read routes | Yes | `backend/src/controllers/projectController.js`, `ticketController.js` | Passed only userId; no role for super_admin bypass. |
| Second-pass decision | Yes | `SecondReviewService.decide`, `backend/src/api/review.js` | Returned resolved pass/second fields even when `run=false`. |
| Agent decision client | Yes | `agent/.../ApiService.secondReviewDecision` | Flattened `pass`/`second` unconditionally. |
| Readiness backlog | Yes | `TicketService.findBacklog`, `TicketReadinessService` | Per-ticket `isReadyForExecution` in enforce mode (N+1). |

**Key insight:** backend-first hardening using existing membership/readiness
infrastructure; no migration or new external service.

## Design summary

**D4 authorization:** `ProjectAccessService.assertProjectAccess(project, userId,
{ role })` authorizes against an already-loaded project: `super_admin` bypass,
project owner match, or an active `project_memberships` row; otherwise 403
`FORBIDDEN`. Missing identity fails closed. `ProjectService.getOne` uses it, and
`ProjectService.getMemberships` always authorizes through it even on direct
service calls. `TicketService` read methods load the project and assert access
before querying; controllers pass `req.user.userId` and `req.user.role`.
`Ticket.findByProject`/`findArchivedByProject`/`findByStatus` add the same
predicate in SQL (owner/member/super_admin) as defense in depth and fail closed
on a null caller. `TicketService.getOne` additionally admits a caller whose id
matches the ticket `owner_id` so non-member ticket owners keep the existing
ticket-detail/edit/status workflow; project-wide list reads remain
project-membership scoped only. The trusted internal scheduler backlog read uses the explicit
`Ticket.findByStatusForScheduler` query. The write-side circular-dependency
check in `TicketService.update` uses
`Ticket.findByProjectForDependencyGraph`, whose explicit predicate mirrors
`canActOnTicketProject` (including `project_admin` and ticket-owner
non-members), because the read predicate intentionally hides rows from those
permitted write actors.

**D11 decision gating:** `SecondReviewService.decide` computes `selected =
run === true`; when false it returns null pass identity, `independent: false`,
empty `previousFindings` and `second: null`, while keeping primary metadata and
caps for the caller. Its skipped pass event also records null
provider/model/promptVersion/fallback and `independent: false`, so the event log
does not resolve a pass identity. The route enforces the same response shape
independently (`pass: null`, `second: null`, `previousFindings: []`,
`skipped: true`, `decision.status: "skipped"`), so even a non-conforming service
result cannot leak a verdict. The Java client only copies
pass/caps/second/previousFindings when `decision.run` is true.

**D9 projection:** `TicketReadinessService.loadContexts(ids)` runs one tickets
query, one planning query, one criteria query and optionally one custom-template
query for all ids, then builds the same context shape as `loadContext` (active
waiver filtering uses one shared `now`). `filterReadyForExecution(ids)` evaluates
each non-grandfathered context and returns ready ids in input order.
`TicketService.findBacklog` enforce mode calls it once and filters dependency-
ready tickets. Warn/off modes skip the projection entirely.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| Per-ticket membership check in controllers only | Small change | Bypassed by direct service/model callers; duplicated | Rejected; enforce in service + SQL predicate. |
| Return 404 for non-members | Hides project existence | Inconsistent with existing `ProjectAccessService`/ticket write semantics | Rejected; use 403 `FORBIDDEN` with 404 only for missing project. |
| Drop `pass` only in route for `run=false` | Fixes HTTP shape | Service and agent still expose stale verdict | Rejected; gate service, route and agent. |
| Cache readiness results in Redis/memory | Fewer DB calls on repeat | Invalidation complexity/staleness risk | Rejected for now; bounded batch projection is exact and deterministic (`00` D1). |

## Data model & migrations

No migration. Read authorization uses existing `projects.owner_id` and
`project_memberships(project_id, user_id)`; readiness uses existing ticket,
planning, criteria and template tables. No backfill or rollback risk.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/projects/:id`, `/:id/tickets`, `/:id/tickets/status/:status`, `/:id/members`, `/:id/users` | JWT | — | Existing shape | 403 non-member, 404 missing project |
| GET | `/api/v1/tickets/project/:projectId`, `.../backlog`, `/tickets/:ticketId` | JWT/agent | — | Existing shape | 403 non-member, 404 missing |
| POST | `/api/v1/tickets/:ticketId/review/second-pass` | Reviewer agent/human with existing gates | `{ parentAttemptId, files?, disagreement? }` | Existing decision/caps/primary/eventId; additive `decision.status`, `skipped`; `pass: null`, `second: null`, `previousFindings: []` when `decision.run=false` | Existing 400/403/404/409 |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Outsider reads project/tickets | Guess project id with valid JWT | 403 response | Service + SQL authorization; route/service/model tests | No action; audit log if repeated |
| Missing caller identity | Legacy/malformed auth context | 403 fail closed | `isProjectMemberForProject` returns false; NFR2 test | Fix caller auth |
| Skipped decision leaks verdict | Service/route returns stale second attempt | Response assertions | Service + route null gating, agent client gating tests | Retry/revert |
| Readiness projection diverges | Waiver expiry/grandfather/template edge | Parity tests | Shared context builder, one `now`, parity/custom-template tests | Revert to single-ticket path if needed |
| Custom template query missing row | Deleted/invalid template | Ticket not ready (`MISSING_TEMPLATE`/required file) | Batch template map mirrors `resolveTemplate`; test | Fix template |
| Project admin non-member expected access | Policy assumption mismatch | 403 test | Explicitly treated as non-member like `ProjectAccessService` | Grant membership if intended |

## Security considerations

- Authentication: existing JWT/agent token middleware; no new token path.
- Authorization / permissions: project reads now require owner, active member or
  `super_admin`; project admins without membership are denied; missing identity
  fails closed. Ticket-detail reads additionally allow the ticket owner so the
  existing ticket-owner edit/status flow remains functional, and the assignee
  lookup (`getProjectUsers`) allows a non-member who owns a ticket in the
  project to load project assignees.
- Project / tenant scoping: service checks plus SQL predicate scope ticket rows
  to the requested project and caller; no cross-project rows leak.
- Secrets: no secrets added or returned; second-pass provider config unchanged.
- Audit: existing readiness/pass events unchanged; skipped decision records a
  skipped event with no provider/model/promptVersion/fallback or independence.
- Input validation: existing Joi schemas unchanged; batch ids come from server
  ticket rows and are parameterized arrays.
- Data exposure: non-member project/ticket reads return no data; skipped
  decision returns null pass/second and empty previous findings.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Agent legacy token lacks owner membership | Agent project read could 403 | Real agent auth sets owner user id; internal scheduler path without actor remains unchanged |
| `run=false` consumers rely on caps | Caps remain present | Route keeps caps object; only pass/second/previousFindings nulled |
| Large backlog id array | Query size | Bounded by backlog page/status result; one ANY array query per table |
| Duplicate/missing ticket ids | Ordering/eligibility | Dedupe in query map, preserve input order, missing ids not ready |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Read authorization | Security boundary across service/model/route | `projectReadAuthorization.test.js`, `projectReadAuthRoute.test.js`, `persistence-layer.test.js` |
| Second-pass gating | API safety/consumer contract | `secondReviewService.test.js`, `secondPassRoute.test.js`, `ApiServiceHarnessTest`, `ReviewWorkerTest` |
| Readiness parity/query count | Semantics and performance | `ticketReadinessProjection.test.js`, `ticketReadinessBacklog.test.js` |
| OpenAPI/generated client | Contract drift | `openapiGitWebhookContract.test.js`, `npm run generate:api` |

## Rollout

1. Deploy backend changes; generated client comment refresh; no flag/migration.
2. Default behavior is unchanged (`SECOND_REVIEW_MODE=off`, warn readiness).
3. Rollback: revert the commit; existing data and tables need no changes.
