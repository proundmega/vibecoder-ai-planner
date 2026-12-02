# 01_ARCHITECT_REQUIREMENT.md - Merge Lifecycle and Conflict Handling (fg-36)

**Related code:** `HarnessTicketProcessor`, `GitHubService`, `WorkspaceManager`, `PhaseService`

## Problem

The harness treats PR creation as the end of the workflow. In reality, a PR has a lifecycle:

- the base branch moves while the agent works;
- the PR becomes dirty or gets conflicts;
- CI checks fail or are still running;
- another PR merges first;
- a human requests a rebase;
- a bad merge needs a revert.

Current gaps:

- `HarnessTicketProcessor` opens PRs against a hardcoded `main`;
- there is no default-branch detection or per-project base configuration;
- review/fix does not check `mergeable` before spending a round;
- there is no rebase/update-branch worker;
- there is no merge queue or CI gate;
- there is no post-merge verification or rollback plan;
- `PhaseService` has no merge state.

## Goals

1. Make base branch configurable and detect the repository default.
2. Keep PRs mergeable: detect conflicts and update/rebase safely.
3. Gate merging on required checks and human/autonomy approval.
4. Serialize merges with a merge queue to avoid races.
5. Verify the base branch after merge and support rollback.
6. Record a complete merge audit trail.
7. Never merge automatically until an explicit policy allows it.

## Non-goals

- Implementing auto-merge in Phase 1 of this ticket (policy comes from fg-52).
- Replacing GitHub branch protection.
- Supporting GitLab/Bitbucket.
- Resolving semantically complex conflicts without a human escape hatch.

## Functional requirements

- **FR1 - Base branch:** resolve with the shared `BaseBranchResolver` (active repo profile > project setting > repo default > `main`/`master`); use it for PR creation and branch updates.
- **FR2 - Mergeability check:** query GitHub mergeable state before review, before fix rounds and before merge.
- **FR3 - Update branch:** merge the base into the ticket branch with a merge commit (no force); rebase only an agent-owned branch with the head SHA pinned and an explicit lease. Re-run verification after the update.
- **FR4 - Conflict handling:** classify conflicts; auto-resolve trivial ones; send complex ones to a fixer/integrator with the conflicting files and both sides.
- **FR5 - CI gate:** require configured checks (tests, lint, security) to pass before merge.
- **FR6 - Merge queue:** serialize merges per repo; re-check the head SHA immediately before merge.
- **FR7 - Merge method:** configurable squash/merge/rebase; preserve PR/review links.
- **FR8 - Post-merge verification:** run smoke checks on the base branch; open an incident/rollback if they fail.
- **FR9 - Rollback:** revert the merge commit or disable the feature behind a flag; notify the ticket owner.
- **FR10 - Audit:** record base SHA, head SHA, checks, approvals, merge commit and rollback in the ticket/PR.

## Assumptions

| ID | Assumption | Impact if wrong | Validation/evidence |
|---|---|---|---|
| A1 | Post-merge verification can read the provider checks attached to the merge commit SHA | A project whose smoke suite is not a provider check needs the deferred command/deploy path (D13) | GitHub `checks.listForRef` + commit statuses; GitLab commit statuses for the merge commit |
| A2 | The merge commit recorded by the merge queue is the commit whose checks represent the merged result | A provider that does not return `merge_commit_sha` or has no commit-check API skips verification with an explicit reason | `merge_queue.merge_commit_sha`; `start()` returns `skipped/no_merge_commit` or `skipped/unsupported_provider` |
| A3 | Verification is opt-in per project and off by default | Enabling it globally would change merge behavior for existing projects | `projects.post_merge_verify` default `FALSE`; started only from the queue after a confirmed merge |
| A4 | A pending/absent check is not a failure before the deadline | Failing immediately would incident every merge whose base CI is still starting | `deadline_at = merged_at + timeout`; only a real failure/unknown state fails immediately |
| A5 | Rollback is a separate, explicit action | Auto-reverting from a verification failure could revert unrelated later merges | fg-36d1 only opens an incident and notifies; fg-36d2 owns rollback |
| A6 | An incident is one row per verification | A retry must not spam the owner | `merge_incidents.verification_id` is unique; audit uses a dedupe key |
| A7 | A rollback is a provider revert PR/MR, not a force-push or history rewrite | A provider without a revert API cannot be rolled back automatically (Forgejo/Gitea fail closed) | GitHub `revertPullRequest`; GitLab revert branch + MR |
| A8 | The revert still needs the normal review/merge gate | The incident stays `rollback_requested` until the revert merges; D16 confirms and closes it | `merge_incidents.rollback_url`/`rollback_requested_at` |

## Change impact

| Area | Impact | Evidence/owner |
|---|---|---|
| Database | New `merge_verifications`/`merge_incidents` tables, project verification policy columns, extended notification type; fg-36d2 adds incident rollback columns and the `merge_rollback_requested` type | `072_post_merge_verify.sql`, `073_merge_revert.sql` |
| Backend API | `GET /git/:ticketId/review/verification`, `POST /git/:ticketId/review/verify`, `POST /git/:projectId/merge-verify/process`; merge/queue responses gain `verification`; fg-36d2 adds `POST /git/:ticketId/review/rollback` | `api/git.js`, `gitController.js` |
| Backend services | New `PostMergeVerificationService` and `PostMergeRollbackService`; the queue starts verification after `markMerged`; provider commit-check and revert methods for GitHub/GitLab; `NotificationService` types; `audit.merge`/`audit.rollback` | `PostMergeVerificationService.js`, `PostMergeRollbackService.js`, `MergeQueueService.js`, providers |
| Background jobs | `MERGE_VERIFY_INTERVAL_SECONDS` sweep (default 300, 0 disables) polls pending verifications | `index.js` |
| Config | `MERGE_VERIFY_INTERVAL_SECONDS`, `MERGE_VERIFY_POLL_SECONDS`; per-project `post_merge_verify*` via `PUT /projects/:id` | `.env.example`, `docker-compose.yml`, `02` |
| Permissions/auth | Verification writes are human owner/super-admin only; reads allow a granted ticket node | route tests |
| Existing behavior | Merges are unchanged when verification is off; a verification failure never un-merges or fails the merge queue row; a rollback opens a revert PR/MR and reopens the ticket (`done -> in_progress`) | `mergeQueueService.test.js`, `postMergeRollbackService.test.js` |
| Downstream tickets | Revert-merge confirmation (D16), command/deploy smoke (D13), merge/rollback metrics (fg-37) | D16, D13 |

## Safety requirements

- Never force-push a shared or human-owned branch. Prefer a merge commit for base updates; an agent-owned branch may be rebased only with a pinned head SHA and explicit lease.
- Never merge without a valid approval and passing required checks.
- Re-run verification after every rebase/update.
- A conflict resolution must not silently drop either side.
- Rollback must be possible without rewriting public history.
- Merging remains disabled unless the policy explicitly enables it.

## Acceptance criteria

1. PRs target the detected default branch, with an optional project override.
2. A dirty PR is detected before review and can be updated and re-verified.
3. A simple conflict can be resolved and re-reviewed; a complex conflict escalates to a human.
4. Merge waits for required checks and the queue; the head SHA is re-checked.
5. Post-merge verification runs and a failure triggers rollback/alerting.
6. Every merge and rollback is auditable.
7. Tests cover dirty PRs, conflicts, CI failure, queue races and rollback.

## Out of scope

- Auto-merge policy design (fg-52).
- Release/deployment pipelines.
- Multi-repo atomic merges.
- Semantic conflict resolution by an LLM without human review.

## Deferred scope

See `00_ARCHITECT_CHECKLIST.md` → Deferred register. This document does not keep a copy.
