# 02 — Design (fg-181)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | yes | `backend/src/api/portfolio.js`, `backend/src/controllers/portfolioController.js`, `backend/src/services/PortfolioService.js` | Polling-only overview/attention; no SSE, state or views. |
| Database table/column | no | `backend/src/migrations/098_work_orchestration.sql` is the last registered migration on this branch | No per-user attention presentation state or saved views. |
| Frontend API client | yes | `frontend/src/api/portfolio.ts` | Overview/attention GET only; no stream, state or view clients. |
| Frontend view/component/route | yes | `frontend/src/views/Dashboard.vue`, `frontend/src/components/PortfolioAttentionInbox.vue` | Polling refresh, local-only filters/resolved IDs; no push/state/views. |
| Agent code | no | `agent/` | Not involved. |

**Key insight:** extend both layers around the existing `PortfolioService`
visibility predicate and curated attention item shape; do not duplicate the
action or item source.

## Design summary

- **Backend SSE (`PortfolioAttentionStreamService`):** `GET
  /api/v1/portfolio/attention/stream` authenticates with `verifyToken`
  (Bearer header), validates filters with Joi, loads the initial feed through
  `PortfolioService.getAttention` (which enforces owner/member/super-admin
  visibility), then opens a `text/event-stream` response. It writes `retry`,
  `event: snapshot`, periodic `: heartbeat` comments and `event: attention`
  only when a single-flight re-poll of the same loader changes a sanitized
  fingerprint. Connections are capped per user and globally (env-configurable
  and clamped), writes check `writableLength`/`maxBufferBytes` and max frame size, treat
  `write()===false` as normal backpressure that waits for `drain` (bounded by
  `drainTimeoutMs`, default 30s) instead of closing immediately, and
  `close`/`error`/`aborted` listeners clear timers/listeners and maps. Refresh errors emit one bounded `stream_error` code (no message) and
  keep the connection open; event payloads pass an allowlist sanitizer.
- **Persistent state:** migration 107 adds `portfolio_attention_states`
  with PK `(user_id, attention_id)`, `project_id`, `item_type` and
  `unread|read|dismissed` state; every read joins visible non-deleted projects
  and applies the portfolio visibility predicate. `PUT /attention/state` validates the item ID
  prefix, positive project and state, verifies project visibility, and upserts
  idempotently (no-op timestamp when unchanged). `GET /attention` queries the
  user's state rows for candidate item IDs, annotates `state`/`stateUpdatedAt`
  (default `unread`), and filters `active` (default, hides dismissed), `unread`,
  `read`, `dismissed` or `all`. State matches require the same project ID.
- **Saved views:** `portfolio_saved_views` stores bounded per-user named filter
  JSON (`projectId`, `type`, `severity`, `state`) with `UNIQUE(user_id, name)`.
  `GET /portfolio/views`, `PUT /portfolio/views` (idempotent upsert by name,
  visibility check on `projectId`, per-user cap `PORTFOLIO_MAX_SAVED_VIEWS`
  default 20/max 50) and `DELETE /portfolio/views/:id` (owner-scoped, idempotent
  `deleted` flag) complete the CRUD without sharing across users.
- **Frontend:** `frontend/src/api/portfolio.ts` adds typed state/view clients and
  `openPortfolioAttentionStream` using `fetch` + `Authorization` header and an
  incremental SSE parser (token never in URL). Dashboard starts the stream after
  mount, updates `attentionItems` from `snapshot`/`attention` events, marks the
  stream Live, reconnects on error with 2s exponential backoff capped at 30s
  (reset on open/event), and leaves the existing visibility-aware poll running
  as the fallback. `PortfolioAttentionInbox` manages per-item state overrides
  (mark read/unread, dismiss, restore), a state filter, and saved-view
  apply/save/delete controls; quick actions remain the existing approval,
  question and sample endpoints.

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| WebSocket channel | Bidirectional, existing ws dependency | No need for client→server messages; extra auth/upgrade surface; task reserves SSE route | rejected |
| EventSource with query-string token | Native browser reconnect | Token leaks into URLs/logs; route uses header auth | rejected |
| Shared server-side pub/sub event bus emitted by every action route | True push | Touches many action paths and audit surfaces; risk of missed/duplicate writes and a second source of truth | rejected; single-flight poll of canonical feed for this bounded slice |
| Store state inside attention rows or action tables | Fewer tables | Mutates canonical sources and risks bypassing approval/question audits | rejected; separate presentation-only tables |
| `fetch` streaming SSE client | Supports Bearer header and custom backoff/fallback | Requires small parser | chosen |

## Data model & migrations

```sql
CREATE TABLE IF NOT EXISTS portfolio_attention_states (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attention_id VARCHAR(200) NOT NULL CHECK (char_length(attention_id) BETWEEN 1 AND 200),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_type VARCHAR(64) NOT NULL CHECK (char_length(item_type) BETWEEN 1 AND 64),
  state VARCHAR(16) NOT NULL DEFAULT 'unread' CHECK (state IN ('unread','read','dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, attention_id)
);
CREATE TABLE IF NOT EXISTS portfolio_saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, name)
);
```

- Migration: `backend/src/migrations/107_portfolio_attention_state.sql`
- Rollback: `backend/src/migrations/107_portfolio_attention_state_rollback.sql`
- Backfill: no; defaults apply to existing users without rows.
- Apply order: appended to `SQL_FILES` in `backend/src/migrations/apply.js`
  after `098_work_orchestration.sql`.
- Indexes: `(user_id, project_id, state)` and `(user_id, updated_at DESC)` on
  states; `(user_id, updated_at DESC)` on saved views.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/portfolio/attention/stream` | Human JWT Bearer | query `projectId`, `type`, `severity`, `state`, `limit` | `text/event-stream` `retry`/`snapshot`/`attention` events + heartbeat comments | 400 invalid filter, 401 auth, 403 non-human/hidden project, 429 stream limit |
| GET | `/api/v1/portfolio/attention` | Human JWT Bearer | query adds `state` (`active` default, `unread`, `read`, `dismissed`, `all`) | existing `{items, page}` with item `state`/`stateUpdatedAt` | 400/401/403 |
| GET | `/api/v1/portfolio/attention/state` | Human JWT Bearer | query `projectId` optional | `{states: [{itemId, projectId, itemType, state, createdAt, updatedAt}], limit: 500}` | 400/401/403 |
| PUT | `/api/v1/portfolio/attention/state` | Human JWT Bearer | `{itemId, projectId, state}` | `{state: {...}}` idempotent | 400/401/403 |
| GET | `/api/v1/portfolio/views` | Human JWT Bearer | none | `{views: [{id, name, filters, createdAt, updatedAt}]}` | 401/403 |
| PUT | `/api/v1/portfolio/views` | Human JWT Bearer | `{name, filters}` | `{view: {...}}` idempotent by name | 400/401/403/409 limit |
| DELETE | `/api/v1/portfolio/views/{id}` | Human JWT Bearer | path UUID | `{id, deleted: boolean}` | 400/401/403 |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Client disconnects mid-stream | Browser navigate/network drop | `req`/`res` close/aborted/error events | Listener/timer/map cleanup; stream cleanup regression tests | None; reconnect is client-driven |
| Backpressured/slow consumer | Client stops reading; `write()` false or buffer high | `writableLength > maxBufferBytes`, undrained past `drainTimeoutMs`, frame > maxEventBytes | Leave frames buffered on `write()===false` and wait for drain; close only on bounded drain timeout or buffer/size cap; stream unit tests | Client reconnects or polls |
| Connection flood | Many tabs/users open streams | Per-user and global active maps | 429 before headers; env-configured clamped limits; unit/route tests | Tune `PORTFOLIO_STREAM_*` env limits |
| Refresh/DB error while streaming | DB unavailable or query error | `loader` rejection in single-flight tick | Emit one `stream_error` code (no raw message), keep connection, retry next poll; test | Check API/DB health; polling still works |
| Viewer hidden/changed project | Project deleted or membership removed | `getAttention` visibility predicate/403 on initial load | Stream closes/403s; refresh loader respects visibility; tests | None; backend is source of truth |
| Concurrent state/view mutation | Double clicks or retries | `ON CONFLICT` upsert, no-op timestamp on same state | Idempotent SQL + tests; state/view row counts remain bounded | Retry safely |
| Saved-view limit race | Many parallel saves at cap | Count check before insert (non-transactional) | 409 response; bounded UI error; limit query test; transaction/advisory lock deferred | Delete old views |
| Migration rollback | Release rollback | `_rollback.sql` drops only new tables/indexes | Real-PG transaction round-trip test | Run rollback then revert app |

## Security considerations

- Authentication: human JWT via existing `verifyToken`; SSE uses the standard
  `Authorization` header and never accepts a token query param.
- Authorization: every attention read/stream calls `assertVisibleProject` for
  explicit filters and the SQL `VISIBILITY_PREDICATE` for all sources; state
  mutations re-check project visibility; saved views are filtered by `user_id`
  and delete is owner-scoped (non-owner gets `deleted:false`). Agents are
  rejected by the service (`requireHumanActor`/stream subscribe guard).
- Input validation: Joi query/body schemas plus service regex checks for attention
  IDs (`prefix:value` allowlist), state enums, UUID view IDs, name/control-char
  and filter allowlist checks.
- Secrets: stream events pass an explicit top-level field allowlist and the
  canonical feed already redacts/curates item text; tests assert sentinel tokens
  are absent from SSE frames/DOM. No prompts, raw logs or provider bodies.
- Audit: presentation state/view rows are not action audit records and do not
  alter approvals/questions/samples; source action endpoints and their audits
  are unchanged. No new audit event is required for read/dismiss metadata.
- Rate limiting/abuse: stream connection caps per user/global; event/backpressure
  limits prevent unbounded memory; state mutations are single-row upserts and
  state read/save/list are bounded.
- Data exposure: errors return standard bounded error envelopes; stream error
  events contain only `ATTENTION_REFRESH_FAILED`; no PII beyond existing
  attention summaries.

## Performance

- Expected load: small number of human operators; each open stream polls the
  canonical feed on a 15s default interval (range 1-300s) with single-flight
  guard. Overview/attention HTTP polling remains compatible.
- Query/index risks: state lookup is by `(user_id, attention_id = ANY(...))`
  over at most ~6k candidate IDs from bounded source scans (500/source) and
  uses the PK; project/state index supports list endpoint. Saved view list uses
  `UNIQUE(user_id, name)`/user index and is capped at 50 rows.
- Pagination: attention keeps existing cursor/limit bounds; saved states list is
  capped at 500; stream snapshots use up to 100 curated items.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| Item ID prefix drifts from feed additions | v2 rejects state/write for new type | Prefix allowlist tested and documented; add prefix when new attention type added |
| Filtered view with hidden project still present in saved filters | Applying it yields 403 from attention API | Visibility checked on save; error shown in UI and no data returned |
| Stream events replace list while user has local resolved items | Resolved item may reappear until refresh | Existing quick-action flow already refreshes; acceptable presentation behavior, server remains source |
| Many tabs exceed per-user limit | Extra tab falls back to polling | Connection limit 429 handled as stream error -> backoff/polling fallback |
| Existing tests expect no extra DB query | Attention query count increments by one state lookup | Updated bounded-query regression test documents 13 queries incl. state |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| SSE auth/cleanup/limits | Long-lived connection/timer leaks, token URL leaks | `portfolioAttentionStream.test.js`, `portfolioRoutes.test.js`, header/URL asserts |
| Presentation-only boundary | State could be confused with action authorization | `portfolioAttentionState.test.js`, source action tests unchanged |
| Migration 107 rollback | DDL/data retention | unit test + real-PG `portfolioAttentionState.integration.test.js` |
| Visibility/secret filtering | Cross-project/secret leak in events | route 403 tests, sentinel asserts in stream/route tests |

## Rollout

1. Apply migration 107 (additive tables); deploy backend and frontend together
   (frontend tolerates missing stream by polling fallback).
2. Rollback: revert frontend/backend artifacts and run migration 107 rollback
   (drops only new presentation tables/indexes; existing portfolio data untouched).
