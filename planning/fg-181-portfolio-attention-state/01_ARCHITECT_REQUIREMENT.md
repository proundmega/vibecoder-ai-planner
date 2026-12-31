# 01 — Requirement (fg-181)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

The fg-153 portfolio attention feed is refreshed by a 30-second poll and has no
per-user triage state. New pending approvals/questions or failed runs only show
up on the next poll or manual refresh; operators cannot mark items read, dismiss
noise, restore it, or save a filtered view. fg-153 explicitly deferred
real-time push (D1) and persistent read/dismiss state with saved views (D3); this
suite implements both without weakening any approval/question/action gate.

## Goals

1. Push attention changes with an authenticated, bounded SSE stream that reuses
   the canonical permission-scoped attention feed.
2. Persist per-user unread/read/dismiss state and bounded saved views keyed to
   the user, project and attention item identity, with idempotent mutations.
3. Wire the frontend Mission Control surface to consume SSE with reconnect
   backoff and safe polling fallback, and add state/saved-view controls.

## Non-goals

- No email/external alerts, cloud services, plugins, WebSockets or a second
  action store (existing quick actions stay canonical).
- No cross-user/shared views, multi-replica pub/sub fan-out, or historical
  analytics (see `00` Deferred register).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | The canonical attention feed (`PortfolioService.getAttention`) remains the single source for item content and visible-project scoping. | SSE could leak or disagree with the feed. | Stream loader calls `getAttention(user, filters)` with the same visibility predicate; route/service tests assert 403/scope behavior. | open |
| A2 | Presentation state is per-user metadata and must never authorize or record approval/question/sample actions. | A new store could bypass approval/question audits. | State rows only store `unread`/`read`/`dismissed`; source actions still call existing endpoints; tests assert no source mutation. | open |
| A3 | The frontend can stream SSE with `fetch` + `Authorization` header; polling remains available if streaming is unavailable. | Token-in-URL or browser EventSource auth gaps. | `openPortfolioAttentionStream` uses fetch + Bearer header and parser tests; Dashboard keeps existing polling and falls back on errors. | open |
| A4 | Existing users with no state/view rows keep the same feed content and order. | Regression for current Mission Control. | Defaults to `unread`, active filter hides only dismissed rows, and fg-153 tests stay green. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add an authenticated Server-Sent Events endpoint (`GET /api/v1/portfolio/attention/stream`) that emits a curated snapshot immediately, sends attention updates when the canonical feed changes, supports project/type/severity/state filters, heartbeat comments, clean disconnect cleanup and bounded per-user/global connection limits with normal `write()===false` backpressure drained before a bounded timeout, and no secrets in events. | Backend route/service tests cover 401/400/403, snapshot/update/heartbeat frames, filters and visibility, per-user/global limits, backpressure/oversized-event close, disconnect cleanup, and sentinel-secret absence. |
| FR2 | Consume the attention SSE stream in the Portfolio Mission Control view with automatic exponential reconnect/backoff and safe fallback to the existing visibility-aware polling/refresh API; preserve existing polling behavior and cleanup on unmount. | Frontend tests cover stream auth/parsing, snapshot/update handling, reconnect delays, polling fallback when SSE fails/is unavailable, unmount cleanup, and existing polling tests remain green. |
| FR3 | Persist per-user unread/read/dismiss presentation state scoped by user/project/attention identity with authorization and idempotent mutations; annotate attention items with state and filter by state while preserving default behavior for users with no saved state. | Migration/service/route tests cover default unread, read/dismissed/restore transitions, idempotent upsert SQL, hidden-project denial, agent rejection, invalid item/state rejection, project-scoped state matching, and no source-row mutation. |
| FR4 | Add bounded per-user saved attention views: list own views, idempotently save/replace by name with validated filters, enforce a configurable per-user cap, check project visibility on save, and delete idempotently only for the owner. | Service/route/migration tests cover list/save/delete happy paths, name/filter validation, limit conflict, cross-user isolation, idempotent re-save/delete, and real-PG apply/rollback. |
| FR5 | Add frontend controls to mark read/unread, dismiss/restore, filter by state, and apply/save/delete saved views with error handling that does not block the attention feed or add privileged action shortcuts. | Component tests cover state mutations and filter transitions, restore from dismissed, error display, saved view apply/save/delete, view errors, and existing quick-action/permission behavior. |

## Non-functional / safety requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR1 | Security/privacy: every stream/read/mutation (including unfiltered attention-state reads) is visibility-scoped to human users; tokens are never placed in stream URLs; events and responses exclude secrets/prompts/raw logs and are bounded by connection/event/buffer limits. | Route/service tests cover unauthenticated/agent/forged-project denial, sentinel secrets absent from events/DOM, event sanitation, config bounds and backpressure close. |
| NFR2 | Performance/operability: stream refresh is single-flight per connection, timers are unref'd and cleared on close/error, queries use bounded scans/indexes, saved state listing is bounded, and polling remains the safe fallback. | Stream tests cover no overlapping refresh, cleanup timers/listeners, bounded config; frontend tests cover pause/cleanup/fallback. |
| NFR3 | Compatibility/quality: migration 107 has a rollback; existing portfolio/approval/question routes and response fields remain backward compatible; OpenAPI/generated client artifacts and contract tests update together; backend/frontend lint, typecheck, build and test suites pass. | Migration unit + real-PG rollback test; full backend/frontend suites, typecheck/lint/build, contract test and generated spec equality pass. |

## In scope

- Backend SSE route/service, validators, state/saved-view persistence, migration
  107 and rollback, OpenAPI annotations/generated artifacts.
- Frontend portfolio API client, SSE consumer/reconnect/fallback, Dashboard and
  attention inbox state/saved-view controls, tests.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | Adds `/portfolio/attention/stream`, GET/PUT `/portfolio/attention/state`, GET/PUT `/portfolio/views`, DELETE `/portfolio/views/:id`; existing overview/attention routes keep working with additive `state` fields/filters. | `backend/src/api/portfolio.js`, `backend/src/controllers/portfolioController.js`, OpenAPI contract test |
| Database/migrations | Migration 107 creates `portfolio_attention_states` and `portfolio_saved_views` with FKs, checks and indexes; rollback drops only those objects. | `107_portfolio_attention_state.sql`, `_rollback.sql`, migration unit + integration tests |
| Frontend | `frontend/src/api/portfolio.ts` adds stream/state/view clients; Dashboard consumes SSE with reconnect/fallback; PortfolioAttentionInbox adds state and saved-view controls. | Vitest tests + typecheck/build |
| Agent/harness | None; SSE/state are human-facing portfolio presentation features. | existing agent tests unaffected |
| Permissions/auth | Standard human JWT auth; project visibility via owner/member/super_admin; state/views are per-user; no action permissions bypassed. | route/service tests |
| Background jobs/external calls | No new jobs or external calls; SSE per-connection polling uses existing service and timers are unref'd/cleaned. | stream tests |
| Downstream tickets | Closes fg-153 D1/D3; fg-153 D2/D4/D5/D6 remain deferred. | `00` Deferred register |
| Rollback | Drop new tables via `_rollback.sql`; revert backend/frontend code and generated artifacts. No existing data is altered. | migration rollback + tests |

## Out of scope

See `00` → Deferred register for the authoritative list (multi-replica
fan-out, external alerts, shared views, saved-view rename UI, analytics).

## Dependencies

- Depends on: `fg-153` (portfolio overview/attention surface).
- Blocks: none.
