# 02_ARCHITECT_DESIGN.md - Review Feedback Loop / Fixer Agent (fg-32)

**Revised:** 2026-11-02 (addresses PR #104 design review)
**Revised:** 2026-11-03 (fg-33 fixer-run integration: run lifecycle, identity rule, API client)
**Related code:** `ReviewProcessor`, `HarnessTicketProcessor`, `WorkspaceManager`, `PhaseService`, `CodeReview.vue`, `PhaseReview.vue`

## Review resolutions (PR #104)

| # | Concern | Decision |
|---|---|---|
| 1 | Fix-request creation contract contradicts itself | fg-31 writes the completed attempt/findings, then calls `POST /tickets/:id/review/request-changes` with `attempt_id`. fg-32 consumes the attempt, creates the fix request and transitions. fg-32 never writes attempts. |
| 2 | Escalation is not phase-aware | Escalation reads the current phase: `review -> human_approval` when in `review`, `in_progress -> review -> human_approval` when in `in_progress`, and a no-op when already in `human_approval`. Other phases fail closed; `in_progress -> human_approval` is never attempted. |
| 3 | Force-with-lease can overwrite a human commit | Add a fast-forward-only publish path pinned to `reviewed_sha`; never reuse `WorkspaceManager.pushCommit()` for shared PR branches. |
| 4 | Fixer worker mode/wiring undefined | Decided 2026-11-28 (option 1): a worker runtime sets `FIX_WORKER_ENABLED=true` and constructs `FixTicketProcessor`; `AGENT_MODE=fix` is deferred. `FIX_LOOP_MODE` only controls dispatch. |
| 5 | Queue/lease schema incomplete | Add `ticket_fix_requests` with lease owner/expiry, attempts, error and active uniqueness; add `POST /tickets/:id/fix/renew`. |
| 6 | Duplicate fix requests not prevented | `UNIQUE(attempt_id)` for automated requests and a partial unique index for one active request per ticket; the POST is idempotent. |
| 7 | Manual mode has no human-auth path | The request-changes endpoint accepts reviewer `X-API-Key` or human JWT; `PhaseService.transition()` to `in_progress` also creates/ensures the request. Normalize `metadata.reason` and `metadata.feedback`. |
| 8 | Budget enforcement undefined | Phase 1 enforces wall-clock and diff caps (fg-30); token/cost hard stops depend on fg-30 Phase 3 and are not claimed until then. |
| 9 | State duplication has no source of truth | `ticket_review_attempts` is authoritative for review data; `ticket_fix_requests` for fix state; ticket fields are denormalized caches updated in one transaction. |
| 10 | Per-project enablement conflicts with a global flag | Add `projects.fix_loop_mode`; `FIX_LOOP_MODE` is the default, the project setting overrides it, and both default to `off`. |

## Design summary

The loop has four roles and two durable records:

```
reviewer harness (fg-31)
  verdict=request_changes
  writes completed attempt + findings
        |
        v
POST /tickets/:id/review/request-changes { attempt_id }   (idempotent)
        |
        v
ticket_fix_requests (queued) + ticket review state
        |
        v
FixTicketProcessor (FIX_WORKER_ENABLED=true)
  - checkout existing PR branch pinned to reviewed_sha
  - prompt with findings + previous verification
  - verify, commit from reviewed_sha
  - fast-forward-only push (abort if remote moved)
        |
        v
in_progress -> review (phase + status), new head SHA
        |
        v
reviewer re-reviews -> approve (human_approval) | another round | escalate
```

The reviewer and fixer never merge. The human approval phase remains the final gate.

## Fix-request creation contract

There is one creation service with two entry points. fg-32 does **not** poll review attempts.

1. fg-31 posts its COMMENT review, then writes the `completed` attempt and findings.
2. For `verdict=request_changes`, fg-31 calls `POST /tickets/:id/review/request-changes` with `{ "attempt_id": "<uuid>" }`.
3. fg-32 validates that the attempt belongs to the ticket, is `completed`, and has `verdict=request_changes`.
4. fg-32 creates one `ticket_fix_requests` row (`source='reviewer'`, `attempt_id` unique) and transitions the ticket `review -> in_progress` (phase **and** status) in the same transaction.
5. If the request already exists for that `attempt_id`, return it with `200` instead of creating a second one. fg-31 may retry the call safely.

If the fg-31 → fg-32 call fails after the review is posted, fg-31 retries; the endpoint is idempotent. A duplicate GitHub review must never create a second fix request.

The fix request stores `branch` and `reviewed_sha`. Resolve both at creation and use the same resolvers in `PhaseService.transition()`.

`branch`:

1. `tickets.branch_name` (migration 008);
2. GitHub PR head ref (`GET /repos/{owner}/{repo}/pulls/{number}` -> `head.ref`), the same lookup used for `reviewed_sha`;
3. if neither is available, fail closed.

**Build-path prerequisite:** `branch_name` is currently written only by the backend branch-creation route (`GitHubService.js:112`). The agent build paths compute `branchName` but only call `updateTicketPrUrl` (`HarnessTicketProcessor.java:170-272`, `TicketProcessor.java:105-181`), so agent-created PRs would have a null branch. Extend the post-PR update (or `updateTicketPrUrl`) to store `branchName`, expose `branch_name` through `Ticket.fromRow` and the ticket API, and keep the GitHub `head.ref` fallback for older rows.

`reviewed_sha`:

1. automated request: the `ticket_review_attempts.reviewed_sha` for `attempt_id`;
2. manual request (no `attempt_id`): the latest `completed` attempt for the ticket;
3. fallback: the PR head SHA from the same GitHub lookup;
4. if unresolved, fail closed with a clear error and do not create the request.

Creation also fails closed if the resolved branch does not match the PR head branch.

**Transaction and re-entry:** when `PhaseService.transition()` is the entry point, it passes its transaction client to `FixRequestService.createOrEnsure()` and does not call back into `transition()`. The endpoint path performs the transition and the fix-request insert in one transaction. If the insert fails, the transition rolls back; if an escalation's second transition fails, the ticket rests in `review` (never `in_progress`) and the next escalation attempt can retry.

### Human/manual path

- The same endpoint accepts a human JWT with `TICKET_STATUS_CHANGE` (the permission already used by `POST /tickets/:id/status` and the project status routes) and `feedback`, without an `attempt_id`. `reviewed_sha` is resolved with the same resolver above (latest completed attempt, else PR head), so a manual request always has a valid base.
- To keep the current UI working without a bypass, `PhaseService.transition()` to `in_progress` from `review` also calls the same `FixRequestService.createOrEnsure()` with `source='human'`.
- Normalize `metadata.reason` (CodeReview.vue) and `metadata.feedback` (PhaseReview.vue) into a single `feedback` field. Both keys are accepted during the transition; `feedback` wins if both are present.

## State model and source of truth

| Record | Authoritative for |
|---|---|
| `ticket_review_attempts` (fg-31) | reviewed SHA, round, verdict, verification, GitHub review id |
| `ticket_fix_requests` (fg-32) | fix state, branch, lease, attempts, last error |
| `tickets.review_state` / `review_round` / `reviewed_sha` / `fix_branch` | denormalized queue/UI cache only |

Update order (single transaction where possible):

1. fg-31 completes the attempt + findings.
2. `FixRequestService.createOrEnsure()` inserts the fix request (idempotent by `attempt_id`).
3. The ticket cache fields are set from the request: `review_state=changes_requested`, `review_round=attempt.round` for reviewer requests (0 for manual), `reviewed_sha=request.reviewed_sha`, `fix_branch=request.branch`.
4. A reconcile job may recompute the cache from attempts + fix requests; if they disagree, the attempts/requests win.

Ticket fields:

| Field | Purpose |
|---|---|
| `review_state` | `none`, `awaiting_review`, `changes_requested`, `fixing`, `fix_failed`, `escalated` |
| `review_round` | 0 for the first review, copied from the attempt on each `request_changes` |
| `reviewed_sha` | SHA the last completed review looked at |
| `fix_branch` | branch/PR branch to reuse |
| `fix_claimed_by` / `fix_lease_expires_at` | lease owner and expiry (`fix_locked_at` was ambiguous) |

## Phase/status transitions

`PhaseService` allows `review -> in_progress`, `in_progress -> review|blocked|backlog`, and `review -> human_approval`. It does **not** allow `in_progress -> human_approval`.

1. **Create fix request:** `review -> in_progress` (phase + status), `review_state=changes_requested`.
2. **Claim/renew:** no phase change; on claim set `review_state=fixing` and update `ticket_fix_requests.state`, lease owner/expiry. While the request is `queued` for a retry, `review_state` stays `changes_requested`.
3. **Fixer completes:** `in_progress -> review` (phase + status, not just status), `review_state=awaiting_review`, `reviewed_sha=<new sha>`; fix request `completed`.
4. **Reviewer:** `approve` -> `review -> human_approval`; `request_changes` -> step 1 with the next round.
5. **Escalate (round limit, no progress, branch moved, repeated failure):**
   - read the current phase; never assume `in_progress`;
   - `phase=review`: `review -> human_approval`;
   - `phase=in_progress`: `in_progress -> review`, then `review -> human_approval`;
   - `phase=human_approval`: no-op (idempotent);
   - any other phase: fail closed, post an error and leave the ticket for a human; do not attempt an invalid transition;
   - set `review_state=escalated`, fix request `escalated`, and write each transition to the phase history.
6. **Failure routing (FR12):** `fix/fail` increments attempts, clears the lease, and resets the request to `queued` with `next_attempt_at` exponential backoff `min(2^(attempts-1) × 60s, 1h)` while `attempts < FIX_MAX_ATTEMPTS` (default **3**, env range 1..10), setting `review_state=changes_requested` so the UI does not show `fixing` while queued. At the limit it sets `failed` and `review_state=fix_failed`, then escalates via step 5, which sets `review_state=escalated`. A ticket is never left in `in_progress` with no claimable queue entry or lease. The caller must own the **live** claim (`lease_expires_at > NOW()`); an expired claim is reclaimable and must not consume an attempt. The worker sends the attempt it started (fg-32-d17): a retry after a lost response is an idempotent `alreadyRecorded` response, so a same-runtime re-claim cannot consume the new attempt. An older caller that sends no attempt still gets a 4xx on a retry instead of a second attempt **while the request is queued/unowned**; after a same-runtime re-claim it can still consume the new attempt, so a mixed-version fleet is not fully protected. An attempt ahead of the recorded count is a 400, not `alreadyRecorded`. If the ticket left `in_progress` while the fix ran, the request is terminated (`failed`, `reason=ticket_not_in_progress`) without a phase write, because a queued request on a non-executing ticket would never be listed. The attempt key is idempotency metadata, not the ownership key (that is the runtime id/trailer, fg-32-d13); the worker drops a pending failure when a new attempt starts, which is what keeps a stale retry away from the new claim. A run-id key would make that guarantee independent of the pending lifecycle; D17 intentionally kept the simpler attempt key.

The queue lists both due `queued` rows and lease-expired `claimed`/`fixing` rows, so a crash or a lost `fix/fail` call cannot leave a request invisible: the next poll reclaims it (with the `fix.lease_reclaimed` audit). The worker also keeps failed `fix/fail` calls (5xx/network) in memory and retries them before polling; a 4xx is terminal.

The build agent polls `status=backlog` only, so fix work needs its own queue and must not be picked up by the normal backlog loop.

## Data model

### Shared fg-31 tables

fg-31 (plan merged, PR #103) defines these; implementation is pending. fg-32 consumes them and must not fork them.

```sql
CREATE TABLE ticket_review_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  reviewed_sha TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('started', 'completed', 'failed')),
  round INT NOT NULL DEFAULT 0,
  verdict TEXT CHECK (verdict IN ('approve', 'request_changes', 'comment')),
  verification JSONB, -- supervisor-captured results; never model-supplied
  github_review_id BIGINT, -- nullable; set by fg-31 after a successful POST
  provider TEXT,
  model TEXT,
  tokens_in INT,
  tokens_out INT,
  duration_ms INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_review_attempt_completed
  ON ticket_review_attempts (ticket_id, reviewed_sha)
  WHERE status = 'completed';

CREATE TABLE ticket_review_findings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id UUID NOT NULL REFERENCES ticket_review_attempts(id) ON DELETE CASCADE,
  finding_key TEXT NOT NULL,
  severity TEXT NOT NULL,
  file TEXT,
  line INT,
  message TEXT NOT NULL,
  suggestion TEXT,
  resolved_at TIMESTAMPTZ, -- set by fg-32 when the finding is consumed/fixed
  UNIQUE (attempt_id, finding_key)
);
```

### New fg-32 table

```sql
CREATE TABLE ticket_fix_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  attempt_id UUID REFERENCES ticket_review_attempts(id) ON DELETE CASCADE, -- null for manual
  source TEXT NOT NULL CHECK (source IN ('reviewer', 'human')),
  branch TEXT NOT NULL,
  reviewed_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'claimed', 'fixing', 'completed', 'failed', 'escalated')),
  feedback TEXT, -- normalized from metadata.reason/metadata.feedback
  claimed_by BIGINT REFERENCES agents(id),
  lease_expires_at TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ, -- retry backoff; null = immediately claimable
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (attempt_id) -- automated idempotency; multiple nulls allowed for manual
);

-- At most one active fix request per ticket.
CREATE UNIQUE INDEX uq_fix_request_active
  ON ticket_fix_requests (ticket_id)
  WHERE state IN ('queued', 'claimed', 'fixing');
```

`queued`/`claimed`/`fixing` are active. `failed` is terminal and must be escalated immediately; it is not active. Retries reuse the same row by returning to `queued` with `next_attempt_at`, so `uq_fix_request_active` stays satisfied.

Add `projects.fix_loop_mode TEXT NOT NULL DEFAULT 'off' CHECK (fix_loop_mode IN ('off','manual','auto'))` (or an equivalent project-settings row) and ship the migration with a rollback.

`claimed_by` stores the numeric `agents.id` (BIGINT), matching
`harness_runs.agent_id`; compare it with the authenticated agent id, not the
agent name or API key.

## Backend API

Use the existing agent mount points (`/tickets`, `/agents`, `/agents-status`); do not introduce a new `/agent` prefix.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/tickets/:id/review/request-changes` | reviewer `X-API-Key` or human JWT | Create/ensure the fix request from `attempt_id` (or manual `feedback`); transition `review -> in_progress`; idempotent |
| GET | `/tickets/:id/review/findings` | agent/human | Current-round findings |
| GET | `/agents/fix-queue?projectId=` | agent | Due fixable requests with branch/PR metadata, findings and manual feedback |
| POST | `/tickets/:id/fix/claim` | agent | Atomic claim with lease |
| POST | `/tickets/:id/fix/renew` | agent | Extend the lease (heartbeat) |
| POST | `/tickets/:id/fix/complete` | agent | Mark push complete, transition to `review` |
| POST | `/tickets/:id/fix/fail` | agent | Release claim, record error, requeue with backoff or escalate at `FIX_MAX_ATTEMPTS` |
| POST | `/tickets/:id/fix/escalate` | reviewer/human | Phase-aware escalation (`review -> human_approval`; `in_progress -> review -> human_approval`; no-op in `human_approval`) |

All agent endpoints use `X-API-Key`, verify project ownership and enforce the lease owner.

Route ordering: mount the `review` sub-router before the generic `/tickets/:ticketId` handlers, following the attachment/deployment precedent in `api/v1/index.js`. `GET /agents/fix-queue` lives in the existing `/agents` router and does not add a new prefix.

## fg-33 integration

### Publish-evidence guard compatibility

fg-33 slice 2 refuses a normal `HarnessRunService.startRun` when the ticket has a PR, or when any prior run for that ticket recorded `pr_url`/`head_sha`. The fixer intentionally needs the opposite: a new run on an `in_progress` ticket with an existing reviewed PR.

Add a fixer-only allowance; do not add a global bypass:

- Extend the run-start contract with `purpose=fix` plus a `fix_request_id` (or a dedicated `startFixRun` endpoint with the same checks).
- The backend verifies the request is claimed by this agent, belongs to the ticket, and its branch/`reviewed_sha` match the current PR head.
- The ticket must still be `in_progress`, and one active fix run/request per ticket is enforced by the existing lease.
- A normal build start (`purpose=build`, the default) keeps the fg-33 guard unchanged.
- Revalidate the claim and remote head immediately before fast-forward publish; a stale claim aborts with `remote_head_moved`/`fix_lease_lost`.
- Contract tests cover: authorized fix run allowed with an existing PR; normal build refused; missing/unclaimed/stale/cross-ticket fix request refused.

### Fixer run lifecycle and identity

The fixer starts, checkpoints, heartbeats and finishes a harness run exactly
like a build run; the fixer-only allowance covers only the PR/head guard.

1. `ApiService.startHarnessRun(..., purpose='fix', fixRequestId=<claimed
   request>, baseSha=<reviewed_sha>)` sends the three new fields to
   `POST /harness/runs`; `HarnessRunService.startRun` validates them.
2. The fixer agent is provisioned with the same `owner_id` as the ticket's
   assigned agent. The existing `t.assigned_agent_id = a.owner_id` check stays
   in force; the fixer allowance does not bypass it. If a deployment cannot
   share the owner, the fix path must use the claimed fix lease as the
   authorization instead — a separate design change, not Phase 1.
3. After start, the fixer records `created`, `cloned`, `session_ready`,
   `prompting`, `verifying`, `publishing` and `done` checkpoints, sends
   heartbeats, and calls `finishRun` with `succeeded` or `failed`.
4. `startRun` still enforces `t.status='in_progress'`, the one-active-run lease
   and the normal PR/head guard for `purpose=build`.
5. `ticket_fix_requests.claimed_by` is the numeric `agents.id` (BIGINT),
   matching `harness_runs.agent_id`; compare it with the authenticated agent
   id, not the agent name or API key.

## Java agent changes

### Worker mode and wiring

- Worker mode (decided 2026-11-28, option 1): a **worker** runtime opts into
  fixing with `FIX_WORKER_ENABLED=true` and polls `GET /agents/fix-queue` after
  its build poll. `isFixWorkerEnabled()` is always false for reviewers and
  planners, so the flag cannot turn a reviewer into a fixer. The runtime role,
  DB grants and `AGENT_API_KEY` identity are unchanged, and
  `HarnessRunService` keeps authorising a fix run with
  `tickets.assigned_runtime_id` — no claim-based authorisation path is needed.
  The trade-off is that one runtime does build and fix sequentially; a
  dedicated fixer runtime (and its claim-based authorisation) is deferred until
  fix throughput needs it.
- Deadline and lease: `FIX_MAX_DURATION_MINUTES` sets the deadline and, with
  +10 min of publish headroom, the derived claim lease. `FIX_LEASE_SECONDS` can
  shorten that lease (fg-32-d8) so a crashed fixer recovers sooner, but never
  extend it. The deadline is checked before clone/session/verify and ignored
  once the `publishing` checkpoint exists. A background heartbeat renews the
  claim every `max(15s, lease/3)` for the whole attempt (clone, session,
  verification, publish), and the phase boundaries renew explicitly; the
  heartbeat stops when the attempt ends, so a crash still releases the claim
  after the configured lease.
- A crashed fixer holds its request until the lease expires (40 min at the
  default, or the shorter `FIX_LEASE_SECONDS` value); a live fixer keeps
  renewing even when the model session runs longer than the lease.
- `AgentApp` constructs `FixTicketProcessor implements TicketWorker` when the
  flag is set; it drains at most one due request per cycle. A supervisor
  poison pill (`AGENT_RUNTIME_STOP_FILE`) may stop a stuck fixer once its
  workspace is idle; the supervisor must not kill a run after the `publishing`
  checkpoint.
- `FIX_LOOP_MODE=off|manual|auto` controls **dispatch** (who may create requests), not the worker mode. Option 1: the same worker runtime sets `FIX_WORKER_ENABLED=true` and drains the fix queue after its build poll, reusing its identity and `assigned_runtime_id`. A dedicated fixer identity (and a claim-based run authorisation) is deferred until fix throughput needs it.
- The fix worker reuses the project's `REPO_OWNER`/`REPO_NAME` and provider config; it does not clone a different repository.

### Configuration propagation

Add these to `AgentConfig` and to the existing `backend/src/services/PoolManager.js` env allowlist (it already forwards `HARNESS_*`):

| Env | Default | Purpose |
|---|---|---|
| `FIX_WORKER_ENABLED` | `false` | a worker also drains the fix queue; never on reviewers/planners |
| `FIX_LOOP_MODE` | `off` | dispatch default; `projects.fix_loop_mode` overrides |
| `FIX_MAX_ROUNDS` | `2` | fix rounds after round 0 |
| `FIX_MAX_ATTEMPTS` | `3` | fixer attempts per request before escalation |
| `FIX_MAX_DURATION_MINUTES` | `30` | fix budget (floor 1, cap 60). The agent's lease is budget + 10 min (capped 24 h) unless the shorter `FIX_LEASE_SECONDS` override is set. `FIX_LEASE_TTL_SECONDS` remains a backend-only fallback when no lease is sent. |
| `FIX_LEASE_SECONDS` | derived | optional shorter agent claim lease (60..budget + 10 min, fg-32-d8); the attempt heartbeat keeps it live, so it only shortens crash recovery, never the working window |

Mirror them in `agent/.env.example` and the README agent env table, and document that `FIX_LOOP_MODE` is dispatch-only while `FIX_WORKER_ENABLED` selects the fix worker. `FIX_LEASE_TTL_SECONDS` stays a **backend-only fallback** for `FixQueueService` when a caller omits the lease; the agent always sends the derived value (budget + 10 min) or the shorter `FIX_LEASE_SECONDS` override.

### API client

Add to `ApiService`:

- `listFixQueue()`
- `getReviewFindings(ticketId)`
- `claimFix(ticketId)`
- `renewFix(ticketId)`
- `completeFix(ticketId, headSha, summary)`
- `failFix(ticketId, reason)`
- `startHarnessRun(ticketId, branch, workspacePath, provider, model, attempt, purpose, fixRequestId, baseSha)` — extend the fg-33 method with the three new fields
- `recordHarnessCheckpoint(runId, step, payload)`, `heartbeatHarnessRun(runId, step)` and `finishHarnessRun(runId, status, error, headSha, prUrl)` — already present from fg-33; reuse them

### Worker steps

1. claim fix request (idempotent; 409 if another live lease owns it);
2. fetch findings + ticket + planning docs;
3. start the harness run with `purpose=fix`, `fixRequestId` and
   `baseSha=reviewed_sha`;
4. record `cloned`/`session_ready` and start heartbeats;
5. checkout the existing branch pinned to `reviewed_sha` (see below);
6. start OpenCode with the fix prompt; record `prompting`;
7. run verification; record `verifying`;
8. collect diff, run `PublishingGuard`, commit from `reviewed_sha`;
9. fast-forward-only publish (see below); record `publishing` and `done`;
10. `finishRun` succeeded; call `completeFix`; never create a PR (the existing
    PR updates automatically);
11. on failure `finishRun` failed, then call `fix/fail` and post the error.

Heartbeat steps: `claiming-fix`, `checking-out`, `fixing`, `verifying`, `publishing-fix`; renew the lease before long steps.

### Production wiring (fg-32c2c3b3b)

`FixWorker` polls one due request per cycle for the runtime's project, claims
it, and runs `FixTicketProcessor` with the production adapters:

- `Workspace` → `WorkspaceManager.cloneExistingBranch(repoUrl, branch,
  reviewed_sha)`;
- `Repo profile` → the active fg-39 profile supplies the sandbox image,
  services, caches, environment, setup/verify commands and timeouts, and the
  run records its id/version. An mTLS profile's client-certificate material is
  fetched from the backend and applied to the effective sandbox before claim;
  its host set must match the profile's declared `egress.mtls.hosts` (fg-32-d15).
  A missing or transiently unavailable profile falls back to autodetection; an
  invalid profile, a profile whose `repo_url` does not match the configured
  repository, a profile whose sandbox cannot be prepared against the planned
  workspace, or mTLS material that cannot be fetched, applied or matched to the
  declared hosts skips the cycle before the request is claimed (fg-32-d12/d15). The
  per-lockfile cache generation is only prepared after clone. An environment-open
  failure at that point is reported as a failed attempt, so `fix/fail` requeues
  with backoff and the retry budget stays bounded; a setup failure before the
  processor starts also now requeues instead of holding the claim until the lease
  expires (fg-32-d16). The attempt is not refunded, so a repeatedly broken sandbox
  escalates at the round cap instead of looping forever;
- `Harness` → sandbox + `SandboxBashBridge`, profile setup install, then one
  OpenCode session through `HarnessPromptRunner` (shared with the reviewer);
  the environment is opened before the prompt because the fix session edits
  files through the bridge;
- `Verification` → profile verify commands through the same sandbox, with
  profile timeouts, refusing to publish when no command was detected;
- `Publisher` → `stageFreshDiff`, `PublishingGuard`, `SecretLeakGuard`,
  `commitStaged` (new: commit without pushing) and `publishFastForward`; one
  retry resolves a `possibly_published` failure by re-reading the remote;
- `Journal` → `renewFix`, `startFixHarnessRun` (`purpose=fix` with the
  profile id/version), then `recordHarnessPublish` plus `finishHarnessRun`,
  carrying the head SHA.

`FIX_WORKER_ENABLED` is only honoured on a worker runtime with
`SANDBOX_MODE=docker`; otherwise the cycle logs once and does nothing. The
prompt carries the ticket's acceptance criteria (`GET
/tickets/:id/acceptance-criteria`) and its planning documents. Completion
(`fix/complete`), failure/backoff and the round cap stay in fg-32d2.

### Existing-branch checkout

`WorkspaceManager.cloneRepo()` creates a new branch with `git checkout -b`. Fix mode needs the existing branch:

- `git clone --branch <branch> --single-branch <repo> <dir>` or clone + `git fetch origin <branch>` + `git checkout <branch>`;
- verify `git rev-parse HEAD` equals `reviewed_sha` before prompting;
- set the commit parent and diff base to `reviewed_sha`;
- never create a new branch;
- scrub credentials after clone, as in fg-30.

### Fast-forward-only publishing

The original `WorkspaceManager.pushCommit()` read the remote SHA and used
`--force-with-lease` against that fresh value, so a human push made earlier in
the run was silently overwritten. Build publishing now refuses to discard work
the agent did not author (`publishBuildCommit`, fg-32c2c3c):

- the branch is absent → push creates it, never forced;
- the branch is an ancestor of the new commit → fast-forward;
- the branch diverged but every commit above our base carries this runtime's
  `Vibecode-Agent-Id` trailer and a valid `Vibecode-Agent-Attempt` trailer → a
  previous attempt of ours, so a retry may replace it with a lease pinned to the
  head just read;
- anything else → `remote_head_moved`; the human (or another runtime) wins.

Ownership is a per-runtime heuristic, not a security boundary: the attempt
trailer is audit metadata, so the same runtime's retry can replace its own
previous attempt, but a stale or different runtime cannot. Only the final
non-blank paragraph is treated as the trailer block; trailer-looking prose
earlier in the message does not count. A commit without a trailer block (a
human commit or a pre-d13 agent commit) fails closed. The fix claim lease
remains the real guard against two fixers. The heuristic also cannot tell a
fg-32 fix commit from a build attempt; the ticket state keeps them apart today
(`in_progress` with a claimed fix request vs `backlog` for build pickup), so a
build retry must not run on a ticket whose fix is in flight.

During a rolling deploy, new commits use `agent+<runtimeId>@vibecode.ai`, so a
pre-d13 agent's author-email check fails closed instead of overwriting a new
commit. A pre-d13 agent commit has no trailer block, so a new agent also fails
closed; an existing branch created by a pre-d13 agent needs an operator
replacement/clean cut before a same-runtime retry can publish.

Fix mode is stricter and never replaces: it only fast-forwards from
`reviewed_sha`.

`WorkspaceManager.publishFastForward(commitSha, branch, reviewedSha)`:

1. `git fetch origin <branch>` immediately before pushing.
2. Resolve the remote head. If it is not `reviewedSha`, abort with `remote_head_moved`; never force or overwrite.
3. Push without force: `git push --no-verify origin <commitSha>:refs/heads/<branch>`; a non-fast-forward rejection is a failure, not a retry-with-lease.
4. Re-read the remote head and require it to equal `<commitSha>`.
5. On `remote_head_moved`, fail the request with a clear reason and escalate for review; the human commit wins.

The supervisor's `Publisher` seam follows the same rule: **a throw means
"not published"**. If the push may have landed but the acknowledgement was
lost, the adapter must check the remote head and return the SHA; it must not
throw. A blank SHA is not a publication, so the processor fails the run.

A publish that succeeded is never downgraded: if `finishRun(succeeded)` fails
after the push, the processor returns `DONE` with a warning (the run is
retried once, and fg-33's finish is idempotent). Completion is independent of
that warning: `FixWorker` always calls `fix/complete`, and a failed call is
retained in memory and retried before the next queue poll (fg-32d2a).

### Fix prompt

`PromptBuilder.buildFix(...)` must include:

- ticket id/title/description and acceptance criteria;
- planning docs;
- current round and reviewed SHA;
- findings with stable ids, severity, file, line, message and suggestion;
- manual `ticket_fix_requests.feedback` when present (with no findings, it is the instruction set; with findings, it is an additional human note);
- previous verification output;
- previous diff summary;
- constraints: fix only the findings, no unrelated refactors, add regression tests, run verification, no commit/push/merge;
- final response: map each finding id to the change made, tests run, residual risks.

The queue row carries the reviewed attempt's evidence (D11): the
`ticket_review_attempts.verification` JSONB linked by
`ticket_fix_requests.attempt_id` supplies the verification results (a separate
`installs` array is prepended with an `install` phase, then `commands`), with a
fallback to the latest terminal fix run's `verification.result` events when the
attempt has none), and the diff summary comes from the terminal run whose
`head_sha` is `fr.reviewed_sha` (build or fix), falling back to the latest fix
run. Verification results are rendered as `[phase:] command (exit N[, timed
out]): output`, filtering the full result set for failures before applying the
10-item cap and truncating each output. The diff summary is
`N files changed, +A/-D: file, ...`. Events are already redacted for storage,
the prompt builder still treats both fields as untrusted data, and the agent
maps empty/missing values back to an empty list/null.

### Completion (`fix/complete`, fg-32d2a)

`POST /tickets/:id/fix/complete` is the only path that moves a fixed ticket
`in_progress -> review`. Body: `{ requestId, headSha, summary? }`.

One transaction, owned by `FixCompletionService`:

1. lock the request by id (or the newest active one) and the ticket;
2. an active request must be owned by the calling runtime, otherwise 403;
3. a request already `completed` returns `alreadyCompleted` and writes
   nothing — the agent's request id is the idempotency key, so a lost response
   is safe to retry. The response reports the stored `tickets.reviewed_sha`,
   and a retry that asks for a different head is a `409` instead of a
   misleading success;
4. `ticket_fix_requests.state='completed'`, lease cleared;
5. `tickets.review_state='awaiting_review'`, `reviewed_sha=<headSha>`;
6. phase `in_progress -> review` through `PhaseService.applyTransition`,
   which writes the ticket row and the phase-history row in the same
   transaction (it refuses to enter `in_progress`, which keeps the readiness
   gate in `PhaseService.transition`).

The **latest** fix run for the request is the evidence, even when its head is
missing: a current run whose `recordHarnessPublish` failed (the D9 warning
path) has a null head, and an older attempt's head must not leak into this
completion. A recorded head that differs from the agent's SHA is a `409`; a
null/blank head is "no evidence" and accepts the agent's SHA.

The agent retries a 5xx/network failure each poll cycle and drops a `4xx`
permanently (a `409` cannot start succeeding by itself). Pending completions
survive a worker rebuild (provider refresh) in memory. After a process restart,
the harness reaper recovers from the latest fix run: an active request
(`claimed`/`fixing`) whose latest run recorded a head and is terminal or has a
stale heartbeat is completed with that head. Recovery runs **before** the
sweep's terminal-run reconciliation, and `reconcileRun()` never adopts or
releases a `purpose='fix'` run, so build-style adoption cannot move the ticket
out of `in_progress` first. The recovery selects the ticket by
`phase='in_progress'` rather than `status`, so a ticket already adopted by an
older sweep is repaired too. A latest run without a head is only an attempt
marker and is left alone. A new attempt supersedes a pending completion for the
same request (`FixWorker` drops it before the run), so an older attempt's head
cannot complete first. A recovery that keeps failing records `last_error` and
moves behind fresh candidates instead of starving the sweep limit. Because fix
runs are excluded from adoption/release, `reconcileRun()` also excludes a fix
run from `needs_operator` while its request is `queued`/`claimed`/`fixing`;
only a `dead_letter` run or a terminal request is an operator hold, so the
normal `fix/fail` requeue (#291) does not page an operator. The
in-process "completed" guard is removed because a successful completion takes
the ticket out of the queue (D10).

## Reviewer changes

fg-31's reviewer persists the attempt and findings, then calls `POST /review/request-changes` with `attempt_id`. It must:

- include `reviewed_sha` and `round`;
- emit stable `finding_key` values so repeats are detectable;
- never approve when verification failed;
- skip a SHA only when a `completed` attempt exists; failed attempts may retry;
- retry the request-changes call idempotently if it fails after posting the review.

## Rounds and escalation

- `FIX_MAX_ROUNDS` default 2 (env range 0..20; tune after dogfooding).
- Round 0 is the initial review; each accepted `request_changes` increments the round. `FIX_MAX_ROUNDS=2` therefore means 2 fix rounds after the initial review (3 reviews total).
- Enforcement lives in `FixRequestService`: round 0 is the initial review (first fix), round 1 the second fix, and so on; a reviewer request whose attempt round is **at or above** the cap (`round >= FIX_MAX_ROUNDS`) escalates (`review -> human_approval`) and returns `{escalated: true, reason: 'max_rounds', round}` instead of inserting a request. `FIX_MAX_ROUNDS=0` therefore allows no fix. The branch lookup is skipped when the cap is already known. Manual (human) requests are never capped. A retry of the same attempt after a committed cap escalation (the request row does not exist) is detected from the `ticket_phases` metadata (`reason=max_rounds`, `attemptId`) and returns the same `{escalated: true, idempotent: true}` result instead of a phase conflict.
- `POST /tickets/:id/fix/escalate` (reviewer agent or human, body `{reason?, requestId?}`) uses the same `FixEscalationService`: phase-aware, no-op in `human_approval`, marks `review_state=escalated`. When `requestId` is omitted it resolves the ticket's active request (`queued|claimed|fixing`) itself and marks it `escalated`; a stale completed/failed id is ignored for marking but the ticket's active request is still resolved and stopped, so it cannot keep running. It locks the request before the ticket, matching claim/complete/fail; the round-cap path performs the same lookup/escalation before locking the ticket, so it cannot invert against a concurrent claim.
- No-progress conditions (FR10, fg-32d1b):
  - fixer produces no new commit / the new head SHA equals the reviewed SHA;
  - the same critical `finding_key` set repeats;
  - verification fails identically twice;
  - the remote branch moved (`remote_head_moved`).
- Enforcement points:
  - **On `request_changes`** (`FixRequestService` + `FixNoProgressService`): compare the latest completed fix request with the new attempt. A re-review at the fixer's base `reviewed_sha` is `no_new_commit`; an identical non-empty critical `finding_key` set is `repeated_critical_findings`. Both escalate instead of creating the next request and return `{escalated:true, reason:'no_progress', detail}`.
  - **On `fix/fail`** (`FixQueueService` + `FixNoProgressService`): `remote_head_moved` and an empty publish (`Nothing to publish`) escalate immediately; a verification failure whose stable fingerprint (command, exit code and output digest) matches the previous attempt twice escalates instead of consuming another attempt (`verification_unchanged`). The previous fingerprint normally comes from the request's stored `last_error`; a failed `harness_runs` row that finished before this claim covers the case where that `fix/fail` never committed (a restart between `finishRun` and `fix/fail`). Only a run whose attempt is above the recorded `attempts` proves a lost call, so a newer `last_error` from a recorded attempt whose `finishRun` failed still wins (fg-32-d20). The result carries `noProgress`.
  - Both use `FixEscalationService` and write `reason=no_progress` plus `detail`/`kind` to the phase history; a retry of the same review attempt returns the same escalation (`idempotent: true`). The ticket ends in `human_approval`, `review_state=escalated`, and the active request is `escalated`.
- On no-progress or round exhaustion, call `escalate(ticketId)`:
  - `phase=review` -> `review -> human_approval`;
  - `phase=in_progress` -> `in_progress -> review -> human_approval`;
  - `phase=human_approval` -> no-op;
  - any other phase -> fail closed and leave it for a human;
  - set `review_state=escalated`, fix request `escalated`;
  - post the outstanding findings and the reason for escalation;
  - do not auto-merge or auto-approve.

## Concurrency and idempotency

- Claim due rows only: `state='queued' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())`, using `SELECT ... FOR UPDATE SKIP LOCKED` or a conditional update; then set `claimed` and the lease.
- `fix/fail` returns the row to `queued` with `next_attempt_at` backoff and `review_state=changes_requested` while `attempts < FIX_MAX_ATTEMPTS`; at the limit it sets `failed`/`fix_failed` and escalates (then `escalated`). The queue never selects `failed`.
- `UNIQUE(attempt_id)` makes the reviewer request idempotent; a repeat returns the existing row.
- The partial unique active index prevents a second queued/claimed/fixing request for the same ticket.
- `POST /tickets/:id/fix/renew` extends the lease; a stale lease is reclaimable with an audit event.
- The partial unique index on `completed` review attempts prevents duplicate completed reviews while allowing retries after a failed attempt.
- GitHub-side dedupe (adopt an existing review by `commit_id` + body marker after a partial publish) is fg-31's contract. `github_review_id` and the marker are written by fg-31; fg-32 treats them as read-only and must not create a second fix request from a duplicate review.
- Unique `(attempt_id, finding_key)` prevents duplicate findings.
- The same worker must not review its own fix; reviewer and fixer identities are separate.

## UI

- TicketDetail review panel: round number, findings by severity, "Send to fixer" (manual mode), "Escalate to human".
- `CodeReview.vue` (`metadata.reason`) and `PhaseReview.vue` (`metadata.feedback`) must call the fix-request path; the backend accepts both keys and stores `feedback`.
- Show fix-in-progress state and last fix summary.
- Surface escalation clearly; never imply the PR was approved.
- Add component/unit tests for the panel, manual request and escalation states.

## Safety

- Reuse fg-30 `PublishingGuard` and supervisor-owned git.
- **Fast-forward only:** no force-push, no force-with-lease, no history rewrite on a shared PR branch.
- Require the branch head to equal `reviewed_sha` immediately before publishing; abort if a human moved it.
- One branch per ticket; reject a fix if the request branch differs from the PR head branch.
- Redact keys/tokens in all messages and logs.
- Phase 1 hard stops: `FIX_MAX_DURATION_MINUTES` wall clock and fg-30 diff caps; stop before publishing if exceeded. Token/cost budgets are **not** enforced until fg-30 Phase 3 lands.
- Human approval remains the final gate.

## Rollout

1. `FIX_LOOP_MODE=off` (default) and `projects.fix_loop_mode=off`: current behavior, no queue.
2. `FIX_LOOP_MODE=manual` / project `manual`: humans create fix requests; agents can claim them.
3. `FIX_LOOP_MODE=auto` / project `auto`: reviewer `request_changes` creates requests automatically.
4. The project setting overrides the global default; both default to `off`.
5. Compare rounds/success rates on real PRs; only then consider enabling auto by default.
6. Keep the legacy review path **shadowed or disabled** per fg-31 (phase filter, no status writes). A write-capable legacy reviewer must not run while the fix loop re-enters `review`.

## Open questions

1. How do we detect "same finding" across rounds reliably: `finding_key`, file+line+message hash, or reviewer-provided ids?
2. Should a human be able to edit/dismiss findings before dispatch?
3. Who can manually escalate: reviewer, human, or both?
4. When fg-30 Phase 3 lands, which budget limits become hard stops for the fixer?

Resolved: the fix state is `in_progress` + `review_state` (no dedicated `fixing` phase), and build/fix loops run as separate identities/containers.

## Deferred scope

See `00_ARCHITECT_CHECKLIST.md` → Deferred register. This document does not keep a copy.
