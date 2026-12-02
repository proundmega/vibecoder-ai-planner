# 02_ARCHITECT_DESIGN.md - Merge Lifecycle and Conflict Handling (fg-36)

## Design summary

Add a `MergeCoordinator` that owns base-branch synchronization, CI gating, merge queueing and post-merge verification. Conflict resolution reuses the fixer harness with a conflict-specific prompt and a strict scope.

```
PR created
  -> mergeability check
       -> clean: review
       -> dirty: merge base -> verify -> review
       -> conflict: conflict worker -> verify -> review
  -> approval + checks
  -> merge queue (per repo)
       -> re-check head SHA + checks
       -> merge
       -> post-merge verification
            -> pass: done
            -> fail: rollback/incident
```

## Components

| Component | Responsibility |
|---|---|
| `BaseBranchResolver` | Read repo default branch / project override |
| `MergeabilityService` | Query GitHub mergeable state and checks |
| `BranchSyncService` | Rebase/merge base into ticket branch safely |
| `ConflictWorker` | Resolve conflicts with an OpenCode fixer prompt |
| `MergeQueue` | Serialize merges per repo with head-SHA recheck |
| `PostMergeVerifier` | Run smoke verification on the base branch |
| `RollbackService` | Revert or feature-flag the merge |

## Base branch resolution

1. active repo profile `base_branch` (fg-39) if present;
2. project setting `base_branch`;
3. repository default branch from GitHub;
4. fallback `main`, then `master`; log the resolution.
Use one shared `BaseBranchResolver` for PR creation, branch updates and post-merge checks; fg-39 stores the profile value but must call the same resolver. Do not hardcode `main`.

## Mergeability and update

- Before review/fix, call GitHub for `mergeable`, `mergeable_state`, `base.sha`, `head.sha`.
- `dirty`/`behind`: fetch base and update the ticket branch with a merge commit from `origin/<base>` (`git merge --no-ff`), preserving published history; resolve only trivial conflicts and re-run verification. Rebase is allowed only on an agent-owned branch with the head SHA pinned and an explicit lease; never force-push a human-owned or shared branch. fg-32's fast-forward-only publish remains the default.
- `blocked`: report missing checks/approvals; do not spend a review round.
- `unknown`: wait/retry with backoff; GitHub computes mergeability asynchronously.

## Conflict handling

- Detect conflicted files with `git diff --name-only --diff-filter=U`.
- If conflicts are limited to generated/lock files, regenerate them (`npm install`, `mvn`, etc.) rather than hand-editing.
- For source conflicts, build a prompt containing both sides, the base and the ticket intent; require the fixer to preserve both behaviors and add tests.
- If the conflict is semantic or the fixer cannot produce a clean verified result, escalate to a human.
- Never silently choose one side.

## CI gate and merge queue

- Required checks are configured per project (`checks_required`).
- Merge queue entry: ticket, PR, head SHA, base SHA, priority, enqueued_at.
- Before merge: re-fetch the PR, require the same head SHA and green checks; otherwise requeue.
- Merge method configurable; default squash for agent PRs if the project uses it.
- One merge at a time per repo; re-run post-merge verification before releasing the queue.

> **fg-36c implementation note:** `MergeService` is the only merge path. It
> enforces the `human_approval` phase, the approved `reviewed_sha`, the
> ticket-PR binding, the project check policy, the provider merge, the
> `audit.merge` event and the `done` transition. `MergeQueueService` layers the
> Postgres queue on top: idempotent enqueue, priority, one claim per project
> (`pg_advisory_xact_lock`), stale-lease reclaim, pinned head/PR recheck and
> evidence/retryable rows. The queue passes the project
> `merge_method`/`merge_require_checks`/`merge_checks_required` to
> `MergeService`, so checks and audit use one gate. The env
> `MERGE_METHOD`/`MERGE_REQUIRE_CHECKS`/`MERGE_REQUIRED_CHECKS` remain the
> fallback for direct service calls and older projects.
>
> The merge endpoint and the queue drain are human owner/super-admin only;
> queue reads allow a granted node. The audit's `approval` evidence
> distinguishes the `human_approval` phase-history row (which may be an
> automated fix escalation) from the actual approver (`mergeActorId`).
>
> GitHub checks are paginated and deduplicated by name with the **newest
> attempt** winning: check runs are keyed on `started_at` (a newer re-run that
> is still in progress must beat an older run that completed later) and
> statuses on `updated_at`; a check run wins over a status. GitLab exposes its
> head pipeline as `pipeline` (`manual`/`canceling`/`waiting_for_callback` =
> pending, `skipped` = success), and any unrecognized status fails closed. The
> evaluator only accepts `success`; an unexpected check state is
> `check_unknown`/failure. No reported checks fails closed unless the project
> disables the gate.
>
> An already-merged review (GitHub `merged=true`, GitLab `state=merged`) is
> reported as `merged`, not `unknown`. The queue passes it through to
> `MergeService`, which still enforces the approved head before reconciling the
> ticket, so a merge done outside the gate is not blocked forever.

## Post-merge verification and rollback

**fg-36d1 implements provider-check verification and incident detection.** The
first slice verifies the checks the provider attaches to the recorded
`merge_commit_sha` (GitHub check runs/statuses; GitLab commit statuses). A
project opts in with `post_merge_verify`; the queue starts verification after
`markMerged`, and a bounded sweep retries pending rows. Running a project smoke
command or polling a deploy preview remains D13.

- **Policy:** `post_merge_verify` (default off), `post_merge_verify_timeout_seconds`
  (default 900) and `post_merge_verify_required_checks` (default all reported).
- **Start:** idempotent per `merge_queue_id`; a disabled project, a merge
  without a commit SHA or a provider without a commit-check API (Forgejo/Gitea)
  returns `skipped` with a reason and writes no row.
- **Evaluation:** a real failure or an unknown state fails immediately; a
  pending check, a missing required name or no evidence stays pending until
  `deadline_at`; a green result passes. A timeout fails with `VERIFY_TIMEOUT`,
  or `VERIFY_NO_CHECKS` when no evidence ever arrived.
- **Incident:** one `merge_incidents` row per verification (unique
  `verification_id`), severity `high` for a failure and `medium` for a timeout,
  with the merge SHA and check evidence. The terminal status and the incident
  are written by one statement, so a transient incident failure leaves the row
  pending for the sweep instead of a terminal row without an incident.
- **Notification:** the project owner and members with `AGENT_READ` receive a
  `merge_verification_failed` notification, redacted/capped by
  `NotificationService`. Only the run that wins the pending->terminal
  transition notifies, so concurrent verify/sweep calls produce one fan-out per
  recipient. If the process dies after the incident commit but before the
  fan-out, the sweep retries the incident; an existing notification row for the
  incident is the idempotency guard.
- **Audit:** a verification outcome is recorded as an `audit.merge` event with
  a `verification` payload and a dedupe key, so a sweep retry cannot duplicate
  it.
- **Never un-merges:** verification failure leaves the queue row `merged` and
  does not move the ticket out of `done`; rollback/revert, reopen and
  owner-confirmed remediation are fg-36d2 (D10).

`MERGE_VERIFY_INTERVAL_SECONDS` (default 300, `0` disables) drives the sweep;
`MERGE_VERIFY_POLL_SECONDS` (default 15) is the minimum delay between attempts.
The sweep also reconciles a merged queue row (last 24h, enabled project,
commit-check provider, merge SHA) that has no verification row, recovering a
transient failure between `markMerged` and the verification insert, and retries
an incident whose notification was lost. It processes at most `limit`
(default 20) pending rows per interval; at a 300s interval against a 900s
deadline that is a scale limit (D15).

### Rollback (fg-36d2)

- **Trigger:** `POST /git/:ticketId/review/rollback` from an open/acknowledged
  incident (or a specific `incidentId`). Human owner/super-admin only; the
  incident's merge commit is pinned and an `expectedMergeCommitSha` mismatch is
  a 409.
- **Claim:** one request moves `open`/`acknowledged` -> `rollback_requested`
  and refreshes `rollback_requested_at`. A fresh concurrent request returns
  `inProgress`; a claim older than 15 minutes can be retried, and the retry
  refreshes the lease so a second concurrent retry also returns `inProgress`;
  an incident with a recorded `rollback_url` returns `alreadyRequested`.
  `rolled_back`/`closed` incidents are terminal; a closed incident returns 409
  even when no `incidentId` is sent, because the latest incident is selected
  without a status filter.
- **Provider:** GitHub opens a revert pull request through the GraphQL
  `revertPullRequest` mutation and records its head as `rollback_commit_sha`;
  GitLab creates a `vibecode/revert-*` branch, reverts the merge commit on that
  branch and opens a merge request, falling back to `squash_commit_sha` for a
  squash merge. The base branch is never pushed directly and history is never
  rewritten. Forgejo/Gitea have no revert API and fail closed.
- **Ticket:** `done -> in_progress` (human actor), `pr_state='reverted'`. A
  failed transition is a warning; the revert PR/MR and incident evidence stay.
- **Audit/notification:** one deduped `audit.rollback` event
  (`rollback:<incidentId>`) and one `merge_rollback_requested` notification per
  project recipient with the revert URL. Both are best-effort after the
  incident records the revert; a failure is returned as a `warning` and the
  revert evidence stays.
- **Completion:** the incident remains `rollback_requested` until the revert
  merges; D16 adds the webhook/reconciler that marks `rolled_back` and closes
  it. The revert itself still goes through the normal review/merge gate.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation/test | Operator action |
|---|---|---|---|---|
| Verification never starts | Merge commit SHA missing / project disabled | `start()` returns `skipped` with a reason | Unit tests for both skip reasons | Enable the policy or verify manually after the provider reports a SHA |
| False incident while CI starts | First snapshot has no/pending checks | `outcome=pending` until `deadline_at` | Pending/no-evidence tests; timeout test | None; the sweep retries |
| Timeout hides an eventually-green merge | Base CI exceeds the timeout | `status=timeout`, incident opened | Timeout test | Raise the project timeout and acknowledge/close the incident |
| Duplicate incident/notification | Concurrent sweeps | Partial unique `merge_incidents.verification_id`; idempotent `ON CONFLICT` | Concurrency/idempotency test | None |
| Provider error storms | 5xx/network on commit checks | Attempts/error recorded; retry until deadline | Provider-error test | Check provider status; the error expires at the deadline |
| Verification fails the merge request | Verification throws after a confirmed merge | Queue catches it and keeps the merge | Queue test (`merge` stays merged) | Inspect the verification row/log |
| Cross-project read/write | A caller guesses a ticket id | Route resolves the ticket's project first | Route auth tests | None |
| Revert opens for the wrong merge | Incident points at a different merge or the PR was retargeted | `expectedMergeCommitSha`/incident SHA mismatch | 409 before the claim; integration test | Refresh the incident; re-verify the merge |
| Two reverts for one incident | Concurrent rollback requests, including retries after the lease | The claim refreshes `rollback_requested_at`; a fresh claim returns `inProgress` | Real-PG concurrency and stale+concurrent tests | None |
| Crashed after the claim | No revert URL yet | Claim age > 15 minutes | Stale claim can be retried and refreshes the lease | Call rollback again |
| Audit/notification lost | The audit or notification write fails after the revert opened | Caught and returned as `warning`; the incident keeps the revert URL | Warning-path test | Retry the audit/notification from the incident |
| Crashed after the provider call | Revert PR/branch exists but the incident has no URL | Stale claim + opportunistic MR lookup / provider conflict | Retry returns the existing MR or a conflict; D16 reconciles the merge | Inspect the revert branch/PR and close or retry |
| Revert PR never merges | Normal review gate blocks it | Incident stays `rollback_requested` | D16 reconciler | Resolve/merge the revert PR/MR |
| Provider lacks revert | Forgejo/Gitea | `supportsRevert` false | 409 `revert_unsupported`; incident restored to open | Revert manually |
| Ticket cannot reopen | Dependencies/readiness or phase changed | Phase transition error | Warning; rollback evidence is kept | Resolve and reopen manually |

## Security considerations

- **Authorization:** verification reads allow the project owner/super-admin or
  a granted ticket node; starting a pass, the sweep and a rollback are human
  owner/super-admin only, matching the merge route. The incident is resolved
  through the ticket's project, never trusted from the body.
- **Input validation:** commit SHA is validated by the provider; the project
  is resolved from the ticket, never trusted from the body; `limit` is bounded.
- **Data exposure:** the incident/verification payload contains check names,
  states and URLs only; notification text is redacted and capped by the
  existing service. No diffs, secrets or full URLs with credentials.
- **Audit integrity:** dedupe keys and the merge-commit scope keep one audit
  row per outcome; the event store remains append-only.
- **Denial of service:** the sweep is bounded (`limit`), the provider call is
  already bounded/paginated, and a row is claimed by a conditional update so
  concurrent sweeps do not duplicate work.
- **No privilege escalation:** a verification/incident id is scoped to the
  ticket's project; IDs are UUIDs.

## Data model

```sql
-- fg-36c: per-project merge policy
ALTER TABLE projects
  ADD COLUMN merge_method TEXT NOT NULL DEFAULT 'squash'
    CHECK (merge_method IN ('squash', 'merge', 'rebase')),
  ADD COLUMN merge_require_checks BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN merge_checks_required JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(merge_checks_required) = 'array');

CREATE TABLE merge_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  pr_number INT NOT NULL,
  provider TEXT,
  head_sha TEXT NOT NULL,          -- reviewed head, pinned at enqueue
  base_branch TEXT,
  base_sha TEXT,
  merge_method TEXT NOT NULL DEFAULT 'squash'
    CHECK (merge_method IN ('squash', 'merge', 'rebase')),
  priority INT NOT NULL DEFAULT 0,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','merging','merged','failed','cancelled')),
  checks JSONB,                    -- normalized gate evidence
  merge_commit_sha TEXT,
  error_code TEXT,                 -- CONFLICT, MERGE_HEAD_MOVED, ...
  error TEXT,
  retryable BOOLEAN NOT NULL DEFAULT FALSE,
  enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  merged_at TIMESTAMPTZ
);

-- One active entry per PR and per ticket; terminal rows are history.
CREATE UNIQUE INDEX uq_merge_queue_active_pr
  ON merge_queue (project_id, pr_number)
  WHERE status IN ('queued', 'merging');
CREATE UNIQUE INDEX uq_merge_queue_active_ticket
  ON merge_queue (ticket_id)
  WHERE status IN ('queued', 'merging');
-- One merge at a time per project.
CREATE UNIQUE INDEX uq_merge_queue_one_merging
  ON merge_queue (project_id)
  WHERE status = 'merging';
```

```sql
-- fg-36d1: post-merge verification policy and records
ALTER TABLE projects
  ADD COLUMN post_merge_verify BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN post_merge_verify_timeout_seconds INT NOT NULL DEFAULT 900
    CHECK (post_merge_verify_timeout_seconds BETWEEN 30 AND 86400),
  ADD COLUMN post_merge_verify_required_checks JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(post_merge_verify_required_checks) = 'array');

CREATE TABLE merge_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merge_queue_id UUID NOT NULL UNIQUE REFERENCES merge_queue(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  merge_commit_sha TEXT NOT NULL,
  base_branch TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','passed','failed','timeout','skipped')),
  required_checks JSONB NOT NULL DEFAULT '[]'::jsonb,
  checks JSONB,                    -- normalized gate evidence
  attempts INT NOT NULL DEFAULT 0,
  error_code TEXT,
  error TEXT,
  deadline_at TIMESTAMPTZ NOT NULL,
  next_check_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE merge_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  merge_queue_id UUID REFERENCES merge_queue(id) ON DELETE SET NULL,
  verification_id UUID REFERENCES merge_verifications(id) ON DELETE SET NULL,
  provider TEXT,
  merge_commit_sha TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','acknowledged','rollback_requested','rolled_back','closed')),
  reason TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'high'
    CHECK (severity IN ('critical','high','medium','low')),
  checks JSONB,
  rollback_url TEXT,               -- fg-36d2
  rollback_commit_sha TEXT,
  rollback_requested_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  rollback_error TEXT,
  notified_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

-- One incident per verification; one verification per merge queue row.
CREATE UNIQUE INDEX uq_merge_incidents_verification
  ON merge_incidents (verification_id);
CREATE INDEX idx_merge_verifications_due
  ON merge_verifications (status, next_check_at) WHERE status = 'pending';
CREATE INDEX idx_merge_verifications_ticket
  ON merge_verifications (ticket_id, created_at DESC);
CREATE INDEX idx_merge_incidents_project_open
  ON merge_incidents (project_id, opened_at DESC) WHERE status IN ('open','acknowledged','rollback_requested');
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `REPO_BASE_BRANCH` | auto | Default project setting; an active repo profile overrides it |
| `MERGE_METHOD` | `squash` | Direct-call fallback; the project `merge_method` wins |
| `MERGE_REQUIRE_CHECKS` | `true` | Direct-call fallback; the project `merge_require_checks` wins |
| `MERGE_REQUIRED_CHECKS` | empty | Direct-call fallback; the project `merge_checks_required` wins |
| `MERGE_QUEUE_LEASE_SECONDS` | `900` | A `merging` row older than this is failed and reclaimed (clamped 30..86400) |
| `MERGE_VERIFY_INTERVAL_SECONDS` | `300` | Sweep interval for pending post-merge verifications; `0` disables the sweep |
| `MERGE_VERIFY_POLL_SECONDS` | `15` | Minimum delay between attempts for one pending verification (clamped 5..300) |
| `POST_MERGE_VERIFY` | `false` | Run post-merge smoke (fg-36c3) |
| `AUTO_MERGE` | `false` | Explicit autonomy opt-in (fg-52) |

Per-project settings are exposed by `PUT /projects/:id`: `mergeMethod`
(`squash`/`merge`/`rebase`), `mergeRequireChecks`, `mergeChecksRequired`,
`postMergeVerify`, `postMergeVerifyTimeoutSeconds` and
`postMergeVerifyRequiredChecks`.

## Tests

- default-branch resolution and override;
- dirty PR update/rebase and re-verification;
- simple and semantic conflicts;
- CI failure blocks merge (missing/failing/pending checks and no evidence);
- paginated checks and newest duplicate-name ordering (check run wins);
- GitLab pipeline mapping (manual = pending, skipped = success) and rebase refusal;
- queue race with moved head SHA, stale-lease reclaim and unique active rows;
- post-merge verification passes/fails/times out, opens one incident, notifies and audits;
- a pending check is retried by the sweep and does not fail early;
- a verification error never fails the merge queue row;
- a rollback opens one revert PR/MR, reopens the ticket, audits and notifies, and refuses a second revert;
- a provider failure restores the incident to open; a stale claim can be retried;
- audit completeness.

## Rollout

1. Base-branch detection + mergeability checks only.
2. Manual "update branch" action.
3. Conflict worker behind a flag.
4. Merge queue in one project.
5. Post-merge verification.
6. Auto-merge only after fg-52 policy and fg-37 metrics.

## Open questions

1. Rebase vs merge for updating the branch?
2. ~~Who owns the merge queue: backend or GitHub's native queue?~~ **Decided in fg-36c: a Postgres-backed queue (advisory lock + partial unique indexes), layered on `MergeService`.**
3. Should conflict resolution consume a fix round?
4. How do we verify a merge without a deploy environment?
5. What is the rollback SLA?

## Deferred scope

See `00_ARCHITECT_CHECKLIST.md` → Deferred register. This document does not keep a copy.
