# 02 — Design (fg-150)

## Current state

- `ForgejoGitProvider` in `backend/src/providers/git/forgejo.js` implements
  connect, branches, reviews, diff and (recently) `getReviewRequest`, but not
  `mergeReview`. `GitProvider.capabilities('forgejo'|'gitea')` leaves
  `supportsMerge`/`mergeMethods` at false/`['merge']`.
- `MergeQueueService.request` checks `capabilities.supportsMerge` before
  enqueuing (`backend/src/services/MergeQueueService.js:246`), so Gitea gets
  `MERGE_BLOCKED` (`state=unsupported`) before `checks`/Jenkins warnings run.
  `MergeService.merge` already pins `reviewed_sha`, verifies the exact review
  head, runs `gateChecks` and calls `this.git.mergeReview` for capable
  providers.
- Ticket UI (`frontend/src/views/TicketDetail.vue`) has phase-flow links and
  `PhaseHumanApproval.vue` only emits phase transitions; there is no Merge
  button calling `POST /api/v1/git/:ticketId/review/merge`. The project
  `MergeQueuePanel` lists/forces queue rows only.

## Design

### Provider merge (`forgejo.js` + `GitProvider.js`)
- Mark `forgejo` and `gitea` capabilities with `merge: true`,
  `mergeMethods: ['merge', 'squash', 'rebase']` (map `rebase` to Gitea `Do:
  "rebase"`; optionally allow `rebase-merge`/`fast-forward-only` only if
  explicitly configured later).
- Implement `mergeReview(projectRepo, reviewNumber, { method, expectedHeadSha,
  commitTitle, commitMessage })`:
  - validate method; reject unsupported with `MergeBlockedError`.
  - `POST /repos/{owner}/{repo}/pulls/{index}/merge` with body `{ Do: method,
    head_commit_id: expectedHeadSha, MergeTitleField/MergeMessageField when
    supplied }`.
  - On non-2xx: 404 → `MergeBlockedError` (not found), 405/409/423 → classify
    head mismatch (`MergeHeadMovedError` when text indicates moved head/SHA) or
    `MergeBlockedError` with safe normalized provider message; 5xx/network →
    `MergeError` carrying `isRetryableStatus` metadata. Redact token/userinfo.
  - On success read back the PR (`getReviewRequest`) to return
    `{ merged: true, sha: merge_commit_sha, method }`; if the read says not
    merged, returns null, or the read fails, fail closed (`MergeBlockedError`
    for missing/not-merged; retryable `MergeError` for transient read failure
    so `MergeService` can reconcile an already-merged review on retry).
- `GitProjectService.mergeReview` already delegates and enforces ticket/review
  URL/number binding; no route contract change.

### Ticket Merge action (frontend)
- Add typed `mergeTicketReview(ticketId, expectedHeadSha)` to
  `frontend/src/api/git.ts` calling `POST /api/v1/git/:ticketId/review/merge`
  with `{ expectedHeadSha }`.
- Add a small `TicketMergeAction.vue` (mounted in `TicketDetail` near phase
  controls) shown only when `ticket.status === 'review'`,
  `ticket.phase === 'human_approval'`, `ticket.reviewedSha` is present and
  `authStore.hasPermission('TICKET_STATUS_CHANGE')`.
- Button click confirms and calls the API with the exact `reviewedSha`; show
  loading/disabled, success message (`merged` / `already merged` / merge
  commit SHA / queued verification) and normalized error message (e.g. checks
  failing/head moved). On success emit refresh so `TicketDetail` refetches the
  ticket/CI checks; no direct provider URL/token is exposed.
- Existing backend route remains the only merge authority, preserving queue,
  audit, traceability and exact-SHA gates.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Gitea merge method unsupported | 405/422 or method validation error | Provider test asserts `MergeBlockedError`; UI shows message | Choose supported method (`merge`/`squash`/`rebase`) |
| Head moved before merge | 409/422 text or pre-check | `head_commit_id` pin + `MergeHeadMovedError`; no second merge | Refresh review and re-approve/merge |
| Checks/Jenkins failing | Merge queue/checks response 409 | Gate runs before provider call; UI shows blocked reason | Fix/finish checks then retry |
| Merge succeeded but response lost | Retry returns already merged / review merged | Provider/queue idempotency tests; MergeService reconciles already merged | Refresh ticket; no duplicate merge |
| Provider token leaks in error | Token substring in error/body | Provider uses normalized provider message; tests assert no token in error | Rotate token if leaked |

## Security considerations

- The browser never receives provider base URL credentials or tokens; only the
  backend provider client uses the stored project repo token.
- Merge requires `TICKET_STATUS_CHANGE` (human) or authorized merger runtime;
  the model/reviewer remains unable to merge directly. Exact head pinning,
  phase, checks and traceability gates stay in `MergeService`/`MergeQueueService`.
- Gitea API error bodies are bounded to 500 chars and normalized/redacted
  (token and URL userinfo) before returning; token never enters URLs, logs,
  argv or stored audit metadata. The post-merge read also redacts/bounds errors.
- No schema or permission migration; rollback is code-only.

## Review focus

- Provider error classification (405/409/423 vs retryable 5xx), fail-closed
  post-merge read verification and already-merged/idempotent behavior.
- Queue request path must let checks gate explain `check_failed` before
  provider support rejection for Gitea; existing unsupported providers still
  fail closed.
- UI visibility permission/phase checks and exact `reviewedSha` payload.

## Rollout

Merge code/UI, run provider/merge/UI unit tests, then validate on a disposable
local Gitea project with failure and green Jenkins builds (`verify-failure`
now expects 409 check_failed; `verify-fix` expects gate success). Revert the
provider capability/merge method and UI button if needed; no database rollback.
