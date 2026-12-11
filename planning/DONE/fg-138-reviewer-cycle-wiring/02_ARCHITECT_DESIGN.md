# 02 — Design (fg-138)

> **Owns:** current-state audit, chosen design, failure modes, security.
> **Not here:** requirements (`01`), verification matrix (`03`), status (`00`).

## Current-state audit (2026-12-11)

| Area | State | Gap |
|---|---|---|
| Reviewer components | `ReviewTicketProcessor`, `ReviewPromptBuilder`, `ReviewResultParser`, `ReviewHarnessClient`, `GitHubReviewService`, `ReviewPhaseReconciler`, `ReviewMode` merged (fg-31a-d) | No runtime caller |
| Agent cycle | `AgentApp` builds `ReviewProcessor` (legacy) only | `ReviewMode` is never read |
| Ticket listing | `?status=review` only | `human_approval` also maps to `status=review`, so legacy can claim it (fg-31 D1) |
| Phase sync | `markReview()` updates status only | No reconcile endpoint; `draft → review` is not an allowed transition |
| Attempts/findings | Tables 062/082 + `ReviewAttemptStore`/`ReviewFindingStore` | No HTTP routes |
| Publishing | `GitHubReviewService` (COMMENT-only, marker dedupe) | Not called |
| Handoff | `POST /tickets/:id/review/request-changes` (fg-32) | Not called |

## Slice 1 — phase safety

```
GET /tickets/project/:id?status=review&phase=review
  model: WHERE project_id=$1 AND status=$2 AND deleted_at IS NULL
           AND ($3::text IS NULL OR phase=$3)

POST /tickets/:id/phases/reconcile
  1. lock the ticket row
  2. status must be review, else 409
  3. phase=review -> idempotent return, no history row
  4. phase in {draft, planning, plan_approved, assigned, in_progress}
     -> UPDATE phase='review' (status unchanged) + ticket_phases row
  5. any other phase (blocked, human_approval, done, deployed) -> 409
```

The endpoint derives the actor from the credential exactly like
`phases/transition` (agent runtime id vs JWT user id); a body cannot claim the
other actor. It never changes `status`, so it cannot bypass the status state
machine or create a `done` ticket.

## Slice 2 — attempt surface

```
POST /tickets/:id/review/attempts            { reviewedSha, round?, provider?, model? }
  -> 200 { attempt, completed, reused }
  one advisory-locked transaction: report completed, reuse the open attempt,
  or insert one (concurrent starts cannot create two open attempts)
POST /tickets/:id/review/attempts/:attemptId/complete
  { verdict, verification?, findings[], githubReviewId?, tokensIn?, tokensOut?, durationMs? }
  -> 200 { attempt }              (findings replaced atomically; idempotent)
POST /tickets/:id/review/attempts/:attemptId/fail { reason }
  -> 200 { attempt }              (retryable; status=failed)
GET  /tickets/:id/review/attempts/:attemptId
  -> 200 { attempt, findings[] }

GET /git/:id/review/mergeability now also returns `headRef` (the PR head
branch) so the reviewer pins `cloneExistingBranch(repo, headRef, headSha)` at
the exact reviewed commit.
```

The completion route takes the same ticket/SHA/pass advisory lock before the
row lock, then replaces findings and completes the attempt in one transaction,
so a concurrent completion cannot overwrite the winner's findings.

Authorisation mirrors the existing reviewer routes: reviewer runtime grant for
agents; human status permission for humans. Attempts are scoped to the ticket
in the path so a runtime cannot complete another ticket's attempt. A completed
attempt is unique per `(ticket_id, reviewed_sha, review_pass)` (migration 082),
so a duplicate completion is an idempotent return or a 409, never a second row.

### Approval route

`POST /tickets/:id/review/approve` lets a reviewer runtime move `review →
human_approval` (the generic transition route only grants `worker`). It checks
`status=review`, then calls `PhaseService.transition`, so the fg-51
traceability gate still applies. Agent callers must supply `attempt_id`; the attempt must be completed,
verdict `approve`, and belong to the ticket. Humans may omit it. Agents
can never request `done`.

## Slice 3 — agent cycle

```
ReviewWorker.pollOnce()
  tickets = api.listReviewTickets(phase=review)     // FR1
  for ticket in tickets:
    skip unless status=review, pr_url, 40/64-char head SHA
    if completed attempt for head SHA: skip
    reconciler.ensureReviewPhase(ticket)            // FR2
    workspace = clone head SHA into temp dir        // disposable, never published
    request = prompt request (ticket, planning, repo rules, PR metadata, diff)
    outcome = processor.process(job)                // fg-31 + fg-137 gate
    if outcome.failed/skipped: fail attempt, stay review
    else:
      attempt = start/reuse attempt
      publish COMMENT review (marker = attempt id)  // GitHubReviewService
      complete attempt with findings/usage/review id
      if verdict=approve and verification passed:
        reconciler.approve(ticket) -> human_approval
      if verdict=request_changes:
        api.requestChanges(ticket, attemptId)       // fg-32 handoff
      else: stay review
```

The worker uses the supervisor host verifier (`ReviewTicketProcessor`,
fg-31's production seam) and never publishes the disposable workspace. Sandbox
review verification and non-GitHub publishing are deferred (D5/D6).

`AgentApp` selection:

```
ReviewMode mode = ReviewMode.fromEnvironment()
legacy:
  reviewProcessor.processReviewCycle()              // writes unless shadow
opencode:
  reviewWorker.pollOnce()
```

Legacy shadow keeps comments but skips status writes; the harness is the only
writer when `opencode` is selected. `opencode` plus `REVIEW_LEGACY_SHADOW=true`
runs both for the bake comparison; only the harness writes. A provider refresh
rebuilds both paths through the same helper: rebuilding only the legacy
processor would re-enable its status writes in shadow mode and leave the
harness on the rotated-away key/model.

## Failure modes

| Failure | Behaviour |
|---|---|
| Missing PR URL / invalid SHA | skip; no attempt completed; retry next cycle |
| Mergeability `conflict`/`draft`/`unknown` | processor skip; retry next cycle (fg-137) |
| Phase not reconcilable | fail attempt with reason; stay `review`; human intervenes |
| Verification fails | verify still returns evidence; `approve` is downgraded to `comment`; attempt completed; stay `review` |
| Head moved before publish | publish throws `HeadMovedException` before the POST; fail attempt; retry on the new head |
| Publish response lost after a possible POST | keep the attempt open; the retry reuses the attempt id and adopts the marker review |
| Publish success + DB write failure | retry adopts the marker review and completes the same attempt; no duplicate review |
| Completed attempt, failed phase/fix side effect | the next cycle retries the idempotent approve or request-changes call |
| Harness/provider unavailable | fail attempt; stay `review`; never auto-approve |
| Attempt start fails | skip the ticket; no publish |

## Security

- The reviewer keeps fg-31's read-only session, denied edit/commit/push/merge
  tools, and a disposable workspace it never publishes.
- Publishing is COMMENT-only; a distinct reviewer identity is deferred (D1).
- Reasons, findings and bodies pass through `SecretRedactor`; the prompt treats
  ticket/PR/planning content as untrusted.
- New routes are agent-scoped: `requireRuntime('running')`,
  `requireTicketGrant(...)`, and a human status-permission check for humans.
- Attempt sub-resources verify the attempt belongs to `:ticketId`.

## Compatibility and rollout

- Default mode stays `legacy`; no behaviour change until an operator sets
  `REVIEW_HARNESS_MODE=opencode`.
- The phase filter is additive; existing callers that omit `phase` keep the
  previous result set. The harness uses `listPhaseReviewTickets()`; plain
  legacy keeps `listReviewTickets()` (status only) because build tickets are
  not phase-reconciled. Only the shadow comparison beside the harness uses the
  phase-scoped list.
- The reconcile endpoint is additive and idempotent; it cannot move status.
- New routes regenerate the OpenAPI document and the frontend client.
