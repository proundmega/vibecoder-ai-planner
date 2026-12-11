# 03 — Implementation (fg-31)

> **Status:** the reviewer components shipped in four slices and the agent cycle
> is wired via `fg-138` (#526-#531); `REVIEW_HARNESS_MODE` selects the reviewer
> (default `legacy`). This file records what merged, the verification evidence
> and the remaining items; the suite's `00` owns the checklist and the deferred
> register.

## Slices

| Slice | Scope | PR / commit |
|---|---|---|
| fg-31a | `ticket_review_attempts` / `ticket_review_findings` stores, attempt status and the completed-review partial unique index | #227 (`01b62021`), migration 062 |
| fg-31b | Review prompt builder (nonce delimiters, bounded, duplicate-key strict) and the structured result parser (verdicts, findings, no model-supplied verification) | #231 (`2087a0b8`) |
| fg-31c | Read-only OpenCode review session (`edit=deny`, shell denied, writable disposable workspace) and the review ticket processor with supervisor-owned verification that fails closed on zero commands | #235 (`b6a56b7a`) |
| fg-31d | COMMENT-only GitHub review publishing with marker/`commit_id` adoption, the phase reconciler before approval, the reviewer identity guard and the `REVIEW_HARNESS_MODE` / `REVIEW_LEGACY_SHADOW` rollout flags | #238 (`f54863b0`) |

## Behavior

- **Read-only model, writable workspace.** The reviewer edits nothing, the
  supervisor never publishes the tree, and verification runs in the supervisor.
- **Approval guard.** `approve` is downgraded to `request_changes` on a critical
  finding or a failed/empty verification.
- **Idempotency.** Only `completed` attempts are unique per
  `(ticket_id, reviewed_sha)`; `failed`/stale `started` attempts retry. A
  post-success DB failure adopts the existing marked GitHub review.
- **Phase safety.** The reviewer reconciles the ticket phase before checkout and
  re-checks the head before posting; it posts COMMENT reviews only (no
  self-approval) and hands the decision to the human-approval phase.
- **Rollout.** `ReviewMode` parses `REVIEW_HARNESS_MODE=legacy` (default) or
  `opencode` and `REVIEW_LEGACY_SHADOW=true`; `fg-138` wires it into
  `AgentApp`/`ReviewWorker`.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| Structured schema | Backend integration | `backend/src/__tests__/integration/reviewStores.integration.test.js` | attempt/finding writes, completed uniqueness, retry of failed attempts | `cd backend && npm run test:integration -- reviewStores` |
| Prompt/parser | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/ReviewPromptBuilderTest.java`, `ReviewResultParserTest.java` | nonce delimiters, strict JSON, verdict mapping | `cd agent && mvn test` |
| Processor | Agent unit | `ReviewTicketProcessorTest.java`, `ReviewHarnessClientTest.java` | read-only session, supervisor verification, approval guard | `cd agent && mvn test` |
| Publishing/reconcile | Agent unit | `GitHubReviewServiceTest.java`, `ReviewPhaseReconcilerTest.java`, `ReviewModeTest.java` | COMMENT-only post, marker adoption, phase reconcile, flags | `cd agent && mvn test` |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-11-24 | `01b62021` | Backend stores + integration | fg-31a review attempt/finding stores merged (#227). |
| 2026-11-24 | `2087a0b8` | Agent unit | fg-31b prompt builder and result parser merged (#231). |
| 2026-11-24 | `b6a56b7a` | Agent unit | fg-31c read-only review session and processor merged (#235). |
| 2026-11-25 | `f54863b0` | Agent unit | fg-31d GitHub publishing, phase reconciler and review mode merged (#238). |
| 2026-12-11 | `8331217d` | Agent + backend | D5 cycle wiring closed by fg-138 (#526-#531): phase queue, attempt routes, `ReviewWorker` and `REVIEW_HARNESS_MODE` selection. |

Dates are the commit dates from `git log --grep=fg-31`; the remaining items
(legacy phase filter, dogfood, legacy deprecation, `04` spec) are in the `00`
deferred register. D5 cycle wiring closed in `fg-138` (`8331217d`).
