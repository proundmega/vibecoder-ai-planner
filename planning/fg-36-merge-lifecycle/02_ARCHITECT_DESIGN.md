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

- Run a configured smoke suite against the base branch (or a deploy preview).
- On failure: create an incident, revert the merge commit (or disable the feature flag), reopen/relabel the ticket, notify the owner.
- Record all steps in the merge audit.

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

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `REPO_BASE_BRANCH` | auto | Default project setting; an active repo profile overrides it |
| `MERGE_METHOD` | `squash` | Direct-call fallback; the project `merge_method` wins |
| `MERGE_REQUIRE_CHECKS` | `true` | Direct-call fallback; the project `merge_require_checks` wins |
| `MERGE_REQUIRED_CHECKS` | empty | Direct-call fallback; the project `merge_checks_required` wins |
| `MERGE_QUEUE_LEASE_SECONDS` | `900` | A `merging` row older than this is failed and reclaimed (clamped 30..86400) |
| `POST_MERGE_VERIFY` | `false` | Run post-merge smoke (fg-36c3) |
| `AUTO_MERGE` | `false` | Explicit autonomy opt-in (fg-52) |

Per-project settings are exposed by `PUT /projects/:id`: `mergeMethod`
(`squash`/`merge`/`rebase`), `mergeRequireChecks` and `mergeChecksRequired`.

## Tests

- default-branch resolution and override;
- dirty PR update/rebase and re-verification;
- simple and semantic conflicts;
- CI failure blocks merge (missing/failing/pending checks and no evidence);
- paginated checks and newest duplicate-name ordering (check run wins);
- GitLab pipeline mapping (manual = pending, skipped = success) and rebase refusal;
- queue race with moved head SHA, stale-lease reclaim and unique active rows;
- post-merge failure triggers rollback;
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
