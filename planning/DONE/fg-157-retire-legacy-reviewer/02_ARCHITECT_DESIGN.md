# 02 — Design (fg-157)

## Current state

- `agent/src/main/java/com/vibecode/agent/harness/ReviewMode.java` reads
  `REVIEW_HARNESS_MODE` (`legacy` default, `opencode`) and
  `REVIEW_LEGACY_SHADOW`; `AgentApp` stores `reviewMode`, builds a
  `ReviewProcessor` for non-OpenCode providers and a `ReviewWorker` when mode
  is `opencode`, and runs a shadow legacy cycle while the harness proves parity.
- `ReviewProcessor` uses direct `AiProvider` implementations and, on approval,
  calls `updateTicketStatus(..., "done")` when its `writeStatus` flag is true.
  It adds no review attestation and does not share the harness's read-only
  workspace/verification path.
- `OpenCodeConfigWriter` already maps `claude`/`anthropic`, `openai`,
  `opencode`, `opencode-go` and the default `vibecode`/custom-base provider; it
  writes the per-run key outside the repo and keeps guarded read/edit/bash
  permissions. `ReviewWorker` is the fg-31/fg-138 harness cycle, including
  `CiClient`, mergeability checks, comment-only publish and phase reconcile.
- Live env/doc references exist in `agent/docker-compose.yml`,
  `agent/.env.example`, root `.env.example`, `README.md`, `AGENTS.md`,
  `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md`,
  `planning/DONE/fg-142-review-harness-provider-defaults/`,
  `backend/src/__tests__/agentReviewComposeWiring.test.js` and agent tests
  (`AgentAppReviewModeTest`, `AgentAppWiringTest`,
  `AgentAppReviewRefreshTest`, `AgentAppMergerTest`, `ReviewModeTest`,
  `ReviewProcessorTest`, `ReviewContextTest`, `ClaudeProviderTest`).

## Design

1. **Parity first.** Keep `ReviewWorker`/`OpenCodeConfigWriter`; add focused
   tests that instantiate the harness config and review runner for every
   provider mapping (`claude`/`anthropic`, `openai`, `opencode`,
   `opencode-go`, generic/custom base URL). Assert the mapped provider id,
   model/base URL, read-only review permissions and existing CI/verification
   wiring. If a provider lacks parity, stop and add an adapter/decision before
   deleting legacy code.
2. **Single reviewer construction.** In `AgentApp`, remove `ReviewMode`,
   `reviewProcessor`, `shouldRunHarnessReviewer` and `shouldRunLegacyReviewer`.
   For a reviewer runtime, build `ReviewWorker` whenever the ticket worker is a
   `HarnessTicketProcessor` (all supported runtimes use it); keep
   `SpecReviewWorker` independent as today. Never construct or poll the legacy
   reviewer and never call `updateTicketStatus("done")` from review code.
3. **Delete legacy stack.** Remove `ReviewMode`, `ReviewProcessor` and its
   legacy prompt/context methods; remove `createAiProvider`, `AiProvider` and
   direct `ClaudeProvider`/`OpenAiProvider`/`OpenAiCompatibleProvider` only
   after confirming no remaining production callers (EvalMain, if independent,
   keeps its own path). Delete/rewrite tests that only exercised removed
   classes; keep tests covering shared review semantics under the harness.
4. **Configuration/docs removal.** Delete both env entries and comments from
   agent Compose/env examples, root/backend docs and live runbooks, including
   `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md`; update
   `AGENTS.md` and `agent/README.md` to state the harness reviewer is the only
   reviewer path. Historical `planning/fg-31-automatic-review-harness`,
   `planning/DONE/fg-138-reviewer-cycle-wiring` and
   `planning/DONE/fg-142-review-harness-provider-defaults` records stay as history;
   live runbooks are updated. Add a cleanup regression test that scans live
   files and asserts the names stay gone; add an agent config startup test
   with both stale variables set to prove they are ignored safely.
5. **Rollout/verification.** Run full agent and backend suites, a disposable
   live review smoke (comment-only review + `human_approval`, no direct `done`)
   and the standard lint/typecheck/build/planning checks. No database, API or
   frontend changes are required.

## Failure modes and recovery

| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Provider mapping regresses | Parity test for that provider type fails | Keep legacy removal blocked; add adapter/mapping before deletion | Restore previous release or fix mapping |
| Stale env file sets old flags | Startup test sets both variables | Values are ignored; startup succeeds | Remove stale vars from env file |
| Reviewer approval writes `done` | Agent review tests assert status/attestation path | Delete legacy status-write path; harness only publishes comments and advances to `human_approval` | Investigate any unexpected transition |
| Provider key leaks during config write/log | Redaction and key-file tests | Keep per-run temp key file, mode-restricted and deleted with temp dir; redact logs | Rotate provider key |
| Reviewer runtime has no harness worker | Agent cycle test/agent log | Clear "reviewer cycle unavailable" warning; no silent legacy fallback | Check runtime role/provider config |

## Security considerations

- Preserve existing review read-only permissions: built-in edit/write/grep/lsp
  denied, guarded tools only, no publish/merge from reviewer.
- `OpenCodeConfigWriter` keeps API keys in a per-run temp file, not argv,
  logs or the repository; `RedactionRegistry` keeps provider/GitHub secrets out
  of emitted logs/events.
- Backend runtime-role and project-grant checks plus review attestation remain
  authoritative; removal must not weaken or bypass them.
- No new network endpoints, secrets, database migrations or image dependencies
  are introduced.
- Rollback is a normal revert of the implementation commit/PR; no data or
  schema cleanup is needed.

## Rollout

1. Merge this plan after parity tests and scope are accepted.
2. Implement in one PR with parity and removal tests; reviewer and author are
   separate sessions.
3. Deploy to pilot with existing reviewer runtime config; remove stale env
   keys during normal rollout if desired (ignored safely).
4. Verify one disposable PR review produces a COMMENT review and moves the
   ticket to `human_approval` without a `done` transition.
