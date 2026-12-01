---
id: "fg-32"
title: "Review Feedback Loop / Fixer Agent"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
created: "2026-10-31"
updated: "2026-12-01"
pr: null
branch: null
depends_on: ["fg-31", "fg-30", "fg-33", "fg-54"]
---

# 00 — Review Feedback Loop / Fixer Agent (fg-32)

> **Owns:** status, ticket map, deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`), file operations (`04`).

**Revised:** 2026-11-02 (addresses PR #104 design review)
**Revised:** 2026-11-03 (fg-33 fixer-run integration: FR13, run lifecycle, identity rule)

> Phase 1 is implemented and dogfooded (2026-12-01). The delivered scope,
> per-file changes and FR1-FR13 verification matrix live in `03`. D18/D19 remain
> blocked on the fg-31 review-attempt writer, D5 is the fg-31 caller, and
> D1-D3/D7 are cross-suite / UI follow-ups.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #104 | ☑ |
| Implementation merged | fg-32 slice PRs #241-#311 (queue, fixer, rounds, escalation, evidence, leases, fingerprints) | ☑ |
| Verification results | 2026-12-01 pilot dogfood on gtd#28 (review -> fix -> review -> human_approval); backend 2440 at `ad3219d2`; fg-32 real-PG 32/32; agent 1306 (212 fg-32 subset re-run) | ☑ |

**Related code:** `ReviewProcessor`, `HarnessTicketProcessor`, `WorkspaceManager`, `PhaseService`, `CodeReview.vue`, `PhaseReview.vue`

## Why this ticket exists

Today the reviewer can say "request changes", but nothing routes those findings back to a Java agent. The review comments are free-text ticket messages that no agent reads, the ticket stays in `review`, and the build agent only polls `backlog`. There is no fixer worker, no reviewed-SHA/round tracking, no same-branch update and no escalation rule.

fg-31 plans the reviewer, its attempt/finding store and the GitHub COMMENT review. This ticket owns the concrete feedback channel, the fix queue/lease, the Java fixer execution and the human escalation path.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. Status and
deferred scope are owned by this document; `01`–`04` link here.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Fix/review cost dashboard | bp-04 | Observability / Billing | TBD (new follow-up) | open |
| D2 | Ship fix/review events to log aggregation | bp-106 | Observability | TBD (new follow-up) | open |
| D3 | E2E coverage for the fix loop UI | bp-99-frontend-testing | Testing | TBD (new follow-up) | open |
| D4 | Human question loop for ambiguous findings | fg-30 | Agent / UX | fg-55 | done (fg-55 human question loop) |
| D5 | Reviewer harness with structured findings and GitHub reviews | fg-31 | Agent / Review | TBD (planned in fg-31 Phase 1) | open |
| D6 | fg-33's publish-evidence `startRun` guard blocks fixer runs on an existing PR; add an explicit fixer-only allow path validated against the claimed fix request, branch and `reviewed_sha` (FR13) | fg-33 | Reliability / Integration | fg-32 (this ticket) | done (fg-33 startRun; `harnessRunService.test.js` "authorises a fix run from the matching claim and skips the PR guard") |
| D7 | Email notifications for fix requests and escalations (no existing email-notification ticket; bp-71 is account lockout) | new | UX | TBD | open |
| D8 | Explicit shorter fix lease override for faster crash recovery (the lease is derived as budget + 10 min) | fg-32c2c3b review | Ops | fg-32c2c3b | done (fg-32-d8) |
| D9 | Retry `completeFix` when a fix attempt returns `DONE` with a warning (the publish succeeded but `finishRun(succeeded)` failed twice), so a live commit is not left half-recorded | fg-32c2c3b3a review | Reliability | fg-32d2 | done (fg-32d2a) |
| D10 | Remove the fix worker's in-process completed-request guard once `fix/complete` exists (fg-32d2); today a restarted worker can re-claim the request after the lease and only the fast-forward publish stops a duplicate | fg-32c2c3b3b | Reliability | fg-32d2 | done (fg-32d2a) |
| D11 | Feed the previous review attempt's verification output and diff summary into the fix prompt (no agent endpoint exposes them yet; `FixClaim.previousVerification`/`previousDiffSummary` are empty) | fg-32c2c3b3b | Agent / Review | new | done (fg-32-d11) |
| D12 | Use the repo profile's install/verification commands, environment and timeouts for fix runs, record the profile id/version on the run, validate the repository binding and pre-validate the profile-compatible sandbox before claim (the post-clone per-lockfile cache generation remains a runtime failure) | fg-32c2c3b3b | Reliability | new | done (fg-32-d12) |
| D15 | Apply repo-profile mTLS egress material to fix runs, requiring the material hosts to match the profile's declared hosts before claim | fg-32-d12 review | Reliability | new | done (fg-32-d15) |
| D16 | Release/requeue a fix request when the sandbox cannot be opened after claim (per-lockfile cache generation or Docker/daemon failure); today the request stays claimed until the lease expires | fg-32-d12 review | Reliability | fg-32d2 | done (fg-32-d16) |
| D13 | Replace the agent-wide `agent@vibecode.ai` ownership heuristic for build publishing with a per-runtime/attempt trailer, so a stale or different agent cannot replace another agent's branch (the fix claim lease remains the real two-fixer guard). The runtime id is the ownership key; the attempt trailer is audit-only, and only the final trailer block counts. | fg-32c2c3c review | Reliability | new | done (fg-32-d13) |
| D14 | Recover a lost fix completion after a **process restart** from the latest fix run (its `head_sha` when recorded, otherwise the run is only an attempt marker) instead of re-claiming the request and failing the fast-forward publish. A worker rebuild from a provider refresh already carries unacknowledged completions across in memory; only a restart needs persistence. Completion already validates against the latest run, so a restart must reuse the same "latest run" rule. Pending `fix/fail` calls are also in memory: the expired-row queue recovers the request after a restart, but not the failed-attempt count, so the retry budget can effectively grow. Recovery runs before terminal-run reconciliation, and fix-purpose runs are never adopted or released by it. A fix run owned by an active request is also excluded from `needs_operator`; only a `dead_letter` run or a terminal request pages an operator. | fg-32d2a | Reliability | new | done (fg-32-d14) |
| D17 | Make `fix/fail` idempotent across a same-runtime re-claim by sending the attempt or run id, so a lost response cannot consume a second attempt after the lease is reclaimed | fg-32d2b review | Reliability | new | done (fg-32-d17) |
| D18 | Derive `ticket_review_attempts.round` server-side (from the ticket's completed attempts) instead of trusting the reviewer-supplied value; the round cap and the idempotent escalation lookup both depend on it | fg-32d1 review | Reliability | fg-31 | open |
| D19 | Compare the reviewer's structured `ticket_review_attempts.verification` JSONB across rounds (per command/exit), not only the fixer's failure reason fingerprint; a fix that keeps failing the same reviewer command is then caught even when the fixer's own verification text differs | fg-32d1b | Reliability | fg-31 | open |
| D20 | Persist the last verification fingerprint independently of the `fix/fail` response (for example on the harness run) so a lost failure or a reclaim after restart does not reset the FR10 "identically twice" comparison (D14/D17 cover the surrounding recovery) | fg-32d1b review | Reliability | fg-33 | done (fg-32-d20) |

## Relationship to fg-54 (planned)

`fg-54` removes `AGENT_MODE` and the project-bound agent identity. Read this
suite with that substitution:

- the **fixer is a `worker` runtime**; `FIX_LOOP_MODE` still controls dispatch,
  but there is no `AGENT_MODE=fix`;
- reviewer and fixer are separate `(node, project, role)` grants, not separate
  key types;
- `tickets.assigned_agent_id` becomes `assigned_runtime_id`, and the fix queue
  resolves the runtime from its grant;
- the fix-request lease here is independent of the run lease
  (`harness_leases`); fg-54 does not add a second run expiry.

## Resolved decisions

- Fix state uses `in_progress` + `review_state`; no new phase.
- fg-31 will write the completed attempt/findings; fg-32's endpoint consumes `attempt_id` and creates the fix request idempotently.
- Escalation is phase-aware: `review -> human_approval`, `in_progress -> review -> human_approval`, or a no-op in `human_approval`; `in_progress -> human_approval` is never attempted.
- Publishing is fast-forward only and pinned to `reviewed_sha`; the existing `pushCommit()` force-with-lease path is not used for shared PR branches.
- The fixer is a `worker` runtime with `FIX_LOOP_MODE` dispatch; fg-54 removes `AGENT_MODE`, so there is no `AGENT_MODE=fix`.
- Fix requests live in `ticket_fix_requests`; review attempts/findings stay in the fg-31 schema.
- Per-project enablement is `projects.fix_loop_mode`, defaulting to off; the global `FIX_LOOP_MODE` is the default.
- fg-33's publish-evidence guard refuses a normal harness run when the ticket has a PR or a prior run recorded `pr_url`/`head_sha`. The fixer uses an explicit allowance (FR13): `purpose=fix`, claimed `fix_request_id`, `baseSha=reviewed_sha`, the same agent owner as the ticket assignee, and the normal build guard unchanged.
