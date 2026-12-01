# 03 — Implementation (fg-36)

> **Owns:** work order, per-file changes, verification matrix, results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status (`00`).

## Plan

- [x] Detect the repository default/base branch instead of hardcoding `main` (fg-36a: shared `BaseBranchResolver`, `projects.base_branch`, profile defaults and the agent no-profile fallback)
- [x] Detect mergeable/conflict state before review and publish (fg-36a2: provider state + normalized `GET /git/:ticketId/review/mergeability`; the reviewer/fixer/merge gates consume it in fg-36b/c)
- [x] Add an update-branch path and a re-verification step (fg-36b1: provider merge with a pinned head and mergeability re-read; the normal review run re-verifies. GitLab fails closed because its rebase API rewrites history (D5); the local rebase for agent-owned branches and the conflict hand-off remain in fg-36b2)
- [x] Decide who resolves conflicts (human, fixer, dedicated integrator) — fg-36b2a: lockfile-only conflicts regenerate, source conflicts dispatch the existing fixer, a capped round escalates; fg-36b2b: the fixer merges the base locally, resolves the markers with both sides in its workspace, and refuses to publish an unresolved merge
- [ ] Define CI check requirements and merge queue ordering
- [ ] Add post-merge verification and rollback/incident handling
- [ ] Add a merge audit trail and human approval gate
- [ ] Add conflict/dirty/CI-failure tests

## Per-file changes

To be filled in when implementation starts.

| File | Action | Change |
|---|---|---|
| `backend/src/migrations/068_project_base_branch.sql` + rollback | add | `projects.base_branch` override, registered after 067 |
| `backend/src/services/BaseBranchResolver.js` | add | profile > project > repository default > `main`; skips invalid/empty legacy values and reports the source |
| `backend/src/services/GitProjectService.js` | edit | resolve the base for branch creation, review creation and the agent credential |
| `backend/src/services/RepoProfileService.js` | edit | default new and generated profiles from the resolver |
| `backend/src/models/project.js`, `backend/src/services/ProjectService.js`, `backend/src/controllers/projectController.js`, `backend/src/validators/projects.js` | edit | expose the project override in `PUT /projects/:id` |
| `backend/src/api/git.js`, `backend/src/controllers/gitController.js` | add | agent/human `GET /git/:projectId/base-branch` |
| `agent/.../service/ApiService.java`, `agent/.../harness/HarnessTicketProcessor.java` | edit | fetch the resolved base when no profile is active; use it for clone and PR base |
| `backend/src/providers/github/index.js`, `backend/src/providers/git/gitlab.js` | edit | expose `mergeable`, `mergeable_state`/`detailed_merge_status`, base/head SHA |
| `backend/src/services/MergeabilityService.js` | add | normalize to `clean`, `conflict`, `behind`, `blocked`, `unstable`, `draft`, `unknown`, `unsupported` |
| `backend/src/services/GitProjectService.js` | edit | include the provider and base/head fields in the review |
| `backend/src/api/git.js`, `backend/src/controllers/gitController.js` | add | ticket-scoped `GET /git/:ticketId/review/mergeability` |
| `backend/src/providers/github/index.js`, `backend/src/providers/git/github.js` | edit | update the review branch through GitHub with an expected head; explicit conflict vs 502, moved head stays 409 |
| `backend/src/providers/git/gitlab.js`, `backend/src/providers/git/GitProvider.js` | edit | GitLab has no non-rewriting update API: no `updateReviewBranch`, `supportsBranchUpdate` false |
| `backend/src/services/BranchUpdateService.js` | add | update decision (`behind`/`conflict`/`unstable`), pinned head, mergeability re-read, structured conflict/retryable |
| `backend/src/services/GitProjectService.js` | edit | `updateReviewBranch` delegation |
| `backend/src/api/git.js`, `backend/src/controllers/gitController.js`, `backend/src/validators/git.js` | add | `POST /git/:ticketId/review/update-branch` |
| `backend/src/services/ConflictClassifier.js` | add | lockfile vs source taxonomy (explicit list, basename match, safe direction) |
| `backend/src/services/ConflictHandoffService.js` | add | report decision: `regenerate` / `fixer` / `escalate` / `manual`; attempt-anchored pin, source-aware dispatch, round-cap reuse |
| `backend/src/services/FixRequestService.js` | edit | `resolveAttemptPin` + `allowApproved` for a conflict found after an approving review |
| `backend/src/api/git.js`, `backend/src/controllers/gitController.js`, `backend/src/validators/git.js` | add | `POST /git/:ticketId/review/conflicts` |
| `backend/src/__tests__/integration/conflictHandoff.integration.test.js` | add | real-PG reviewer hand-off, idempotent retry, cap escalation, head mismatch, human manual source |
| `agent/.../service/WorkspaceManager.java` | edit | `mergeBaseForConflicts` (no-ff, abort when clean) and `unmergedPaths` |
| `agent/.../harness/FixTicketProcessor.java` | edit | merge before the prompt, unresolved-merge refusal before verification |
| `agent/.../harness/PromptBuilder.java` | edit | conflict section with both sides and lockfile regeneration hints |
| `agent/.../harness/FixWorker.java` | edit | base-branch resolution and the merge/assert adapter |
| tests | add | resolver units, project validator/service, git route, real-PG resolution, agent fallback, mergeability normalization/provider/route, branch update service/provider/route, conflict classifier/hand-off/route |

## Dependencies

- fg-30, fg-31, fg-32

## Verification matrix (canonical)

One row per requirement from `01`. A requirement with no row is not done.

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend + agent | `baseBranchResolver.test.js`, `projectValidator.test.js`, `projectModel.test.js`, `projectService.test.js`, `gitRoutes.test.js`, `gitProjectService.test.js`, `githubService.test.js`, `repoProfileService.test.js`, `repoProfiles.test.js`, `HarnessTicketProcessorTest`, `ApiServiceHarnessTest`, `RepoProfileTest` | Profile/project/repository/fallback order (blank-profile inherit, explicit-repo fallback), project override validation/keep/clear and mapping, branch/review/credential resolver use, route auth, real-PG migration/resolution, agent blank-profile/backend-failure fallbacks, invalid profile base fail-closed, base-branch client parsing/errors | `npm test -- baseBranchResolver.test.js projectValidator.test.js projectModel.test.js projectService.test.js gitRoutes.test.js gitProjectService.test.js githubService.test.js repoProfileService.test.js`; `npx jest --config jest.integration.config.js src/__tests__/integration/repoProfiles.test.js`; `mvn -o -Dtest=HarnessTicketProcessorTest,ApiServiceHarnessTest,RepoProfileTest test` |
| FR2 | Backend | `mergeabilityService.test.js`, `gitRoutes.test.js`, `gitProjectService.test.js`, `gitProviders.test.js` | GitHub/GitLab state mapping, boolean fallback, unsupported providers, ticket-scoped route/auth | `npm test -- mergeabilityService.test.js gitRoutes.test.js gitProjectService.test.js gitProviders.test.js` |
| FR3 | Backend | `branchUpdateService.test.js`, `gitProjectService.test.js`, `gitProviders.test.js`, `gitRoutes.test.js` | Update decision, pinned expected head, GitHub provider merge, GitLab fail-closed (`state=unsupported`), conflict vs 502 classification with `details.retryable`, moved head 409, route auth | `npm test -- branchUpdateService.test.js gitProjectService.test.js gitProviders.test.js gitRoutes.test.js` |
| FR4 | Backend + agent | `conflictClassifier.test.js`, `conflictHandoffService.test.js`, `gitRoutes.test.js`, `integration/conflictHandoff.integration.test.js`, `WorkspaceManagerTest`, `FixTicketProcessorTest`, `PromptBuilderTest` | Lockfile vs source classification, regenerate decision, attempt-anchored fixer hand-off (cap/no-progress/escalation are the fg-32 rules, unit-tested there; this slice adds real-PG cap, pin, idempotency and source coverage), source-aware dispatch, unsafe path rejection (C0/C1, Unicode separators, bidi controls), route auth; worktree marker scan (unstaged resolution passes, staged marker fails), real two-parent merge commit with the base head as ancestor, fix-only guard/diff base, pre-prompt install skipped on conflicts | `npm test -- conflictClassifier.test.js conflictHandoffService.test.js gitRoutes.test.js`; `npx jest --config jest.integration.config.js src/__tests__/integration/conflictHandoff.integration.test.js`; `mvn -o -Dtest=WorkspaceManagerTest,FixTicketProcessorTest,PromptBuilderTest test` |
| FR5 | | | | |
| FR6 | | | | |
| FR7 | | | | |
| FR8 | | | | |
| FR9 | | | | |
| FR10 | | | | |

## Review checklist

- [ ] Every `FR*`/`NFR*` has a passing row in the matrix
- [ ] Error paths and edge cases are covered, not only the happy path
- [ ] Migration has a rollback and is registered in `apply.js`
- [ ] API contract matches `02`; OpenAPI/types regenerated if it changed
- [ ] No secret, `.env`, `Jenkinsfile`, or unrelated file touched
- [ ] `04` (if present) matches what was actually built

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-11-29 | `ce8c5da` | backend 2300; real PG 41; agent 1300 (10 skipped) | Base-branch resolution (FR1). `BaseBranchResolver` resolves active repo profile > `projects.base_branch` > repository default > `main`, skipping invalid legacy values and reporting the source. Migration 068 adds the project override (exposed by `PUT /projects/:id`), branch/review creation and agent credentials use the resolver, new profiles default from it, and `GET /git/:projectId/base-branch` serves it to the agent. When the profile base is blank (or there is no profile) the agent fetches the resolved branch and uses it for the clone and PR base; blank means inherit, with `main` only as the backend-failure fallback. Updated drafts keep a blank base as inherit; a non-blank invalid base is rejected by `RepoProfile.validate()` (fail closed). `ApiService.getBaseBranch` has direct HTTP parsing/null/error tests. Mergeability (FR2) follows as fg-36a2. |
| 2026-11-29 | `6b661aa` | backend 2349; real PG 41; agent 1300 (10 skipped) | Review mergeability (FR2). GitHub exposes `mergeable`/`mergeable_state` and base/head SHA; GitLab maps `has_conflicts` and the complete `detailed_merge_status`/legacy `merge_status` table. `MergeabilityService` normalizes to `clean`, `conflict`, `behind`, `blocked`, `unstable`, `draft`, `unknown` or `unsupported`; generic `not_mergeable`/`cannot_be_merged*` states use `has_conflicts` for conflict vs blocked, transient CI (`ci_still_running`, `external_status_checks`, `commits_status`) is retryable `unstable`, policy states (`jira_association_missing`, `title_regex`, `merge_time`, security/approval) are `blocked`, and an unrecognized or missing GitLab state is **unknown**, never clean from the conflict-only boolean. `state` is authoritative; `mergeable` is the provider boolean (GitLab: conflict-only). `GET /git/:ticketId/review/mergeability` serves it to reviewers/workers and humans; GitHub's async `unknown` and transient `unstable` are retryable. Reviewer/fixer/merge consumption is wired in fg-36b/c. |
| 2026-11-30 | `cd62787c` | backend 2402; real PG 45; agent 1301 (10 skipped) | Update-branch (FR3, first slice). `POST /git/:ticketId/review/update-branch` merges the base into the review branch through GitHub's "Update branch" with no force and an optional pinned `expectedHeadSha`. GitLab fails closed (`state=unsupported`, `supportsBranchUpdate` false) because it has no non-rewriting update API (D5). Only an explicit conflict is `state=conflict`; a rate limit, 5xx or refused update is a 502 `REVIEW_UPDATE_FAILED` whose `details.retryable` is visible over HTTP, and a head that moved between the pre-check and the provider call stays a 409. A successful update whose mergeability is still the old state is retryable (GitHub's async computation, D6). `BranchUpdateService` only updates `behind`/`conflict`/`unstable` and re-reads mergeability afterwards. Conflict classification and the fixer hand-off, plus the local rebase and the GitLab path, are fg-36b2. |
| 2026-11-30 | `68aee0b` | backend 2429; real PG 50; agent 1301 (10 skipped) | Conflict classification and hand-off (FR4, first slice). The agent reports the paths it could not merge; `ConflictClassifier` separates regenerable lockfiles (explicit basename list) from source conflicts and biases an unknown name to `source`. `ConflictHandoffService` returns `action=regenerate` for a lockfile-only conflict and rides the existing fix-request path for a source conflict. A reviewer report requires the completed review attempt: the request is created with `attemptId`, so the fg-32 round cap, no-progress rule, escalation and lease apply (the real-PG suite adds cap, pin, idempotency and source coverage), and the head is pinned to the attempt (an `approve` verdict is allowed because a conflict can surface after approval). The dispatch mode is asserted for the caller's source (`reviewer` for a node, `human` for a person), so `FIX_LOOP_MODE=manual` still accepts a human report. Reporter paths are normalised and rejected when absolute, UNC, `..`, empty or containing C0/C1 controls, Unicode line separators or bidi controls; a human report cannot carry an attempt (it stays an uncapped manual request), and an empty report is a 400. `POST /git/:ticketId/review/conflicts` serves workers/reviewers and humans. Agent-side detection and the local rebase (plus the GitLab path, D5) are fg-36b2b. |
| 2026-12-01 | `e743621` | backend 2440; real PG 52; agent 1319 (10 skipped) | Conflict resolution in the fixer (FR4, second slice). Before the prompt, the fixer fetches the base and attempts a `--no-ff --no-commit` merge: a clean merge is aborted so the reviewed tree is untouched, a conflicting one stays in progress with both sides. The conflicted paths are named in an untrusted block in the fix prompt, which tells the model to regenerate lockfiles with the package manager instead of hand-editing them and that the supervisor stages the worktree (no `git add` required). A merge that fails without conflicts is aborted and reported, never left half-applied, and the fetch/merge are bounded by the fix deadline. After the model runs, any remaining marker in the conflicted worktree fails the run with `conflict_unresolved`; the same scan runs on the guarded tree in `commitStaged`, so a staged marker cannot be pushed either. Publishing creates a **real merge commit** whose first parent is the reviewed SHA (fast-forward still holds) and whose second parent is the fetched base head, so the branch contains the base history and the PR/MR three-dot diff is fix-only. The publishing guard, secret scan and diff summary use that base head as their base, so a base branch that moved more than the file limit no longer fails a valid fix. The pre-prompt dependency install is skipped when the merge conflicted (a conflicted lockfile is not installable) and runs again after resolution in `verify`. The base comes from the repo profile or the backend resolution (fg-36a); when neither resolves, the merge is skipped rather than guessed. This is also the GitLab path: the merge commit is pushed fast-forward, so no provider update API is needed (D5 closed). A deterministic supervisor-side lockfile regenerator is D8. |
