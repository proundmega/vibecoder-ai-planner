# 02 — Design (fg-153)
## Current state
- `frontend/src/views/Dashboard.vue` lists projects, agent summary and usage;
  `ApprovalsQueue.vue` calls global pending approvals; `QuestionInbox.vue`
  lists questions with a project filter.
- Project-scoped data lives in `tickets`, `approval_requests`,
  `ticket_questions`, `harness_runs`, `ci_builds`, `merge_queue`,
  `harness_budget_policies`, `project_autonomy_policies`, `project_repos` and
  `usage_logs`; no service composes them into a portfolio snapshot or ranked
  attention feed.
- Existing action routes are canonical: approval approve/reject, question
  answer/quick permissions/doom-loop actions, ticket merge/status actions.
  Reusing them avoids a second action store or divergent authorization.

## Design
### Backend: PortfolioService + controller/router
- Add `backend/src/services/PortfolioService.js` and
  `backend/src/controllers/portfolioController.js`; register a dedicated
  `/api/v1/portfolio` router before generic project routes if needed. Auth uses
  `verifyToken` and only human users (no agent credentials).
- **Visible projects:** resolve current user; `super_admin` sees all
  non-deleted projects; otherwise projects where `owner_id = user` or matching
  active `project_memberships` (same semantics as project access). Add tests
  with owner/member/stranger/super-admin.
- **`GET /portfolio/overview?limit&cursor`** returns
  `{ projects: [{ id, name, description, lastActivityAt, ticketCounts: {
  total, backlog, inProgress, review, done, blocked, humanApproval },
  runs: { active, stale }, pendingActions: { approvals, questions },
  mergeQueue: { active, failed }, ci: { recentFailures, lastFailureAt },
  budget: { spendUsd, capUsd, utilization }, autonomy: { mode,
  rolloutStage, canaryReady, killSwitch }, repo: { connected, provider,
  ciConfigured } }], page }`.
  Aggregation uses one visible-project query plus bounded grouped queries
  keyed by visible project IDs (no per-project N+1); counts are capped/last
  activity uses timestamps; no secret/credential columns selected.
- **`GET /portfolio/attention?projectId&type&severity&limit&cursor`** composes
  canonical item objects with stable keys
  `{ id, type, projectId, ticketId?, runId?, questionId?, approvalId?,
  severity: critical|high|normal|info, title, summary, createdAt, link,
  action }`:
  - `approval_pending` from pending `approval_requests`;
  - `question_pending` from pending `ticket_questions` (`permission`,
    `doom_loop`, free-form kinds);
  - `ticket_blocked` / `ticket_stale` from blocked/ready or stale
    review/in_progress state;
  - `ci_failure`/`check_failure` from recent failed `ci_builds`/gate evidence;
  - `merge_queue_failed`/`merge_conflict`/`external_merge_reconciled` from
    `merge_queue` and ticket/external-merge markers;
  - `run_stale`/`run_error` from `harness_runs`;
  - `budget_alert`/`kill_switch`/`canary_not_ready` from budget/autonomy state.
  Sort deterministically by severity then timestamp/id; dedupe by canonical
  source key; filters/pagination applied after visibility scoping; summaries
  are short and redacted/bounded (no prompts, logs or tokens). Action metadata
  names existing UI action or link only; no mutation.
- Optional additive indexes only if query plans show need; include rollback.

### Frontend: Mission Control
- New `frontend/src/components/PortfolioAttentionInbox.vue` and
  `frontend/src/components/PortfolioProjectCard.vue`; `Dashboard.vue` (or a
  route-preserving wrapper) renders project health cards + the inbox with a
  project/type/severity filter and refresh button.
- Quick actions call existing `api/approvals`, `api/questions` and navigation
  links; after success, remove/refresh affected item and update counts; errors
  show inline without losing the rest of the feed; actions hidden/disabled by
  the same permission rules used by existing views.
- Polling interval is configurable, pauses when document hidden/unmounted, and
  never overlaps an in-flight request. Links route to project ticket/run/queue
  tabs; no raw ids-only dead ends.
- Health cards show ticket breakdown, active/stale runs, pending actions,
  CI/queue state, budget utilization, autonomy/canary/kill-switch and repo/CI
  connectivity with empty/error fallbacks per card.

## Failure modes and recovery
| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Cross-project data leak | Another project appears for owner/member or forged filter | Visibility predicate tests + payload assertions | Fix predicate before release |
| Attention feed duplicates or misorders actions | Same source count mismatch/duplicate keys | Canonical source key + deterministic sort tests | Inspect source row, fix mapping |
| Slow dashboard during many projects | Overview/attention query cap/timeout | Bounded grouped queries, limit/cursor, no N+1 tests | Increase index or pagination cap |
| Quick action fails | Existing API returns 4xx/5xx | Inline error, no optimistic state corruption, refresh from source | Retry from ticket/approval page |
| Polling overlaps or leaks timers | Hidden/unmount race | Visibility-aware single-flight polling test | Disable polling interval |
| Secret appears in summary/link | Sentinel fixture value | Curated fields/summary bounds + token-free payload tests | Redact field and add regression test |

## Security considerations
- Enforce visibility on the server for both overview and attention endpoints;
  never trust client `projectId` filters. Use the same owner/member/super-admin
  rules and permission checks as existing project/approval routes.
- Select only display-safe fields; never select or return repo tokens, provider
  credentials, raw prompts, question secrets, CI logs or full error bodies.
  Bound title/summary lengths and item/page counts.
- Quick actions only call existing authenticated endpoints; the portfolio
  service is read-only except no writes at all in FR1/FR2. Readiness/
  traceability/merge gates remain authoritative.
- Add authorization tests for multiple owners, members, super-admin, revoked
  membership and agent tokens being rejected. No new secrets or environment
  variables.

## Review focus
- Project visibility and attention source completeness/ordering; query bounds
  and no N+1 fan-out; action permission/error behavior; polling lifecycle;
  compatibility with existing Dashboard/Approvals/Questions routes; no secret
  fields in response/UI.

## Rollout
Implement service/API + controllers and tests, then UI with feature flags not
needed; keep existing routes. Validate with disposable multi-project fixture
(owner/member/stranger, approvals/questions/CI/queue/budget/kill-switch rows),
run backend/frontend suites and a live UI smoke; rollback by reverting routes
and view (and index migration if added).
