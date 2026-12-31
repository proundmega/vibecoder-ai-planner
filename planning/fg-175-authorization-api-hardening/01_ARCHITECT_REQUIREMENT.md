# 01 — Requirement (fg-175)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

Project and ticket read helpers accept a user id but ignore it:
`ProjectService.getOne` returns any project, `Ticket.findByProject` and
`Ticket.findArchivedByProject` return any project's tickets, and related
detail/status/backlog reads had no membership gate. Non-members can therefore
read another project's data by id.

The fg-47 second-pass decision route always returns a resolved `pass` object and
can return an existing completed `second` attempt even when `decision.run` is
false, making an unexecuted pass look executed to a future consumer. The agent
client currently flattens those fields regardless of `decision.run`.

In enforce mode, `TicketService.findBacklog` calls
`TicketReadinessService.isReadyForExecution` per ticket, reloading ticket,
planning, criteria and template rows for every backlog item (N+1).

## Goals

1. Enforce owner/active-member/super_admin project authorization on project
   and ticket reads, fail closed on missing identity, and prevent cross-project
   leakage in project-scoped read endpoints.
2. Make a `run=false` second-pass decision explicitly skipped with no resolved
   pass/verdict, and gate the agent consumer on `decision.run`.
3. Replace the per-ticket backlog readiness loop with a bounded batch
   projection preserving exact readiness semantics, gate modes and ordering.

## Non-goals

- New database migrations, schema changes or new services.
- Changing write-side ownership rules, permissions tables or auth token shape.
- Changing second-pass trigger policy, caps, escalation, provider credentials or
  readiness evaluator rules.
- Caching readiness results across requests.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Project membership is represented by project ownership or `project_memberships`; `super_admin` is the only project-read role bypass matching `ProjectAccessService`, except a ticket owner may read their own ticket detail to preserve the existing owner workflow. | A legitimate admin or ticket-owner flow could be denied, or an outsider allowed. | `ProjectAccessService` contract, `projectReadAuthorization` and `projectReadAuthRoute` tests. | validated |
| A2 | Real JWTs and agent auth populate `req.user.userId` and `req.user.role`; controllers can pass them to service reads without changing the HTTP contract. | Some callers would fail closed with 403. | `backend/src/auth.js`, `verifyTokenOrAgent`; route tests. | validated |
| A3 | Existing second-pass consumers only use pass/provider/caps/second fields when `decision.run` is true. | Agent behavior could regress on a skipped decision. | `ReviewWorker` gating and agent tests. | validated |
| A4 | Batch loading tickets, planning files, criteria and optional custom templates preserves the per-ticket context exactly. | Readiness parity would differ for waivers, grandfathering or custom templates. | Projection parity/custom-template tests. | validated |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Project and ticket reads (`ProjectService.getOne`, `TicketService.findByProject`, `findArchivedByProject`, `findByStatus`, `findBacklog`, `getOne`, project member/status routes) authorize the caller as project owner, active project member or `super_admin`; `TicketService.getOne` additionally permits the ticket owner to read their own ticket detail so the existing owner edit/status workflow is preserved, and `getProjectUsers` permits a ticket owner in the project to load assignee options. Non-members get 403, missing projects 404, and `Ticket` model project queries enforce the project predicate in SQL. | Service, model and route tests cover owner/member/super_admin positives, ticket-owner non-member detail access 200, non-owner outsider 403, missing-identity negatives, archived/status/backlog reads and no ticket rows returned to outsiders. |
| FR2 | When `SecondReviewService.decide` returns `run=false`, it returns no resolved pass identity, prior findings or second-attempt verdict; the route returns `decision.status: "skipped"`, `skipped: true`, `pass: null`, `second: null`, `previousFindings: []`; and the agent `secondReviewDecision` client ignores pass/caps/second/previousFindings unless `decision.run` is true. | Service, route and agent tests assert a no-run decision with a completed second attempt cannot expose or use its verdict, while `run=true` responses remain unchanged. |
| FR3 | Enforce-mode backlog readiness uses a bounded batch projection (`loadContexts`/`filterReadyForExecution`) with a constant query count independent of backlog size, preserving exact eligibility (waivers, expiry, grandfathering, templates, evaluator), `READINESS_GATE_MODE` behavior and input ordering. | Parity, ordering, query-count and custom-template tests prove batch results match single-ticket checks and query count does not grow with ticket count. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Backward compatibility: no DB migration; default-off second-pass and warn/off readiness modes keep existing behavior; `run=true` decision shape and existing API envelopes stay compatible; generated OpenAPI/client artifacts are refreshed. | Existing backend/agent suites pass; OpenAPI contract tests pass; new fields are additive. |
| NFR2 | Security fail-closed: missing caller identity never grants project read access; `project_admin` is not an implicit read bypass; SQL and service layers both scope rows to the project; skipped second-pass responses expose no stale verdict. | Negative tests for missing identity, outsider and project_admin non-member; model SQL predicate assertions; route 403/404 tests. |

## In scope

- Backend project/ticket read authorization and controller/service/model tests.
- Second-pass decision service/route gating, OpenAPI/client refresh, agent
  client/worker tests.
- Batch readiness projection and backlog wiring/tests.
- Planning suite and fg-45/fg-47 deferred register/index reconciliation.

## Out of scope

Summarise only. The authoritative list is `00` → Deferred register.

- Cross-request readiness caching and other bulk-reader reuse — see `00` D1.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Project/ticket read routes now return 403 for non-members (404 missing); second-pass decision response adds `decision.status`/`skipped` and nulls pass/second when `run=false`. | `backend/src/api/review.js`, controllers, OpenAPI artifacts |
| Database / migrations | None; read predicates use existing `projects.owner_id` and `project_memberships`. | `backend/src/models/ticket.js` |
| Frontend | Generated client comment refreshed; no runtime frontend change. | `frontend/src/api/generated/services/TicketsService.ts` |
| Agent / harness | `ApiService.secondReviewDecision` gates pass/caps/second fields on `decision.run`; worker already gates and gains regression coverage. | `agent/.../ApiService.java`, `ReviewWorkerTest` |
| Permissions / auth | Read paths now enforce owner/member/super_admin; missing identity fails closed. | `ProjectAccessService`, tests |
| Background jobs / external calls | None; scheduler internal `findBacklog(projectId)` path remains authorized by its caller context. | `TicketService.findBacklog` |
| Downstream tickets | Closes fg-45 D4/D9 and fg-47 D11; `fg-46` can reuse the projection later (D1). | fg-45/fg-47 registers |
| Rollback | Revert the code/tests/docs commit; no migration rollback required. | git revert |

## Dependencies

- Depends on: fg-45 (readiness/access helper), fg-47 (second-pass decision).
- Blocks: none.
