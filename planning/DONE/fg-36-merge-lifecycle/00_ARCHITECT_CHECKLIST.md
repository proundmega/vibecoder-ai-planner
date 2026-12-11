---
id: "fg-36"
title: "Merge Lifecycle and Conflict Handling"
status: done
priority: "P1"
effort: "Large"
scope: "Agent"
created: "2026-10-31"
updated: "2026-12-04"
pr: 331
branch: "feat/fg-36d2-rollback"
depends_on: ["fg-30", "fg-31", "fg-32"]
---

# 00 — Merge Lifecycle and Conflict Handling (fg-36)

> **Owns:** status, ticket map, deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`), file operations (`04`).

**Related code:** `HarnessTicketProcessor`, `GitHubService.createPullRequest`, `WorkspaceManager`, `PhaseService`

## Why this ticket exists

The harness opens a PR and stops. It does not handle a moving base branch, merge conflicts, CI checks, merge queues, post-merge verification or rollback. PR #99 already demonstrated how quickly a branch becomes dirty when master moves.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Implementation completed | Slices #302, #305, #308, #313, #315, #318, #319, #326 and #331, merged as `27944bfa` (reviewed head `f2edbe0f`) | ☑ |
| Verification results | `03` → Results: backend 2669; full real-PG integration 268 (1 skipped); frontend 635; agent 1319 (10 skipped) | ☑ |
| Suite closed | #331 merged; D14 closed by fg-82 (#385); D6 closed by fg-85 (#391); D7 closed by fg-88 (#397); D2 closed by #416; D4 closed by fg-94 (#409); D3 closed by fg-102 (#428, `059f8699`); D8 closed by fg-109 (#444, `351aa510`); D1 closed by fg-137 (#523) and fg-138 (`8331217d`); D13 split; deploy preview done by fg-114 (#456, `09e711e1`), smoke command done by fg-115 (#460, `93cfe2f8`); D12 closed by fg-68 (#343); D15 closed by fg-69 (#349); D16 closed by fg-67 (#338) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. Status and
deferred scope are owned by this document; `01`–`04` link here.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Reviewer should check mergeability before review | fg-31 | Review | done in `fg-137` and wired in `fg-138` | done (#523, `5d154acf`; wiring `8331217d`) |
| D2 | Fixer round for conflicts | fg-32 | Agent | `fg-36b2`: a source conflict creates a fix request through the completed review attempt (round cap, no-progress, lease and idempotency apply); a lockfile-only conflict returns regenerate; verified by `conflictHandoffService.test.js` (15), `conflictClassifier.test.js` (6), `fixRequestService.test.js` (36; attempt validation, round cap and `no_progress`), `fixQueueService.test.js` (35; live/expired lease) and `gitRoutes.test.js` (80) | done (#416) |
| D3 | Measure merge/rollback outcomes | fg-37 | Evaluation | `fg-102`: Prometheus merge/rollback/verification outcome counters and a merge-duration histogram, ready for the fg-37 evaluation harness | done (#428, `059f8699`; dashboards tracked by fg-102 D1) |
| D4 | Merge queue audit events | fg-41 | Observability | `fg-94`: queued merges carry the `merge_queue` id in `audit.merge`; the rollback producer is verified | done (#409, `99df1f21`) |
| D5 | GitLab review branch update without rewriting history | fg-36b | Git | fg-36b2b: the fixer creates a real merge commit (first parent reviewed SHA, second parent base head) and pushes it fast-forward; no provider update API needed | done |
| D6 | Poll GitHub's asynchronous branch-update result | fg-36b | Git | `fg-85`: re-read mergeability a bounded number of times before returning retryable | done (#391) |
| D7 | Human branch update is owner/super-admin only | fg-36b | Security/UX | `fg-88`: verified owner/super-admin allowed, non-owner 403, granted-node path unchanged | done (#397) |
| D8 | Deterministic supervisor-side lockfile regeneration | fg-36b | Agent | `fg-109`: after the model session the supervisor deletes a conflicted `package-lock.json` and regenerates it from the merged manifest before verification; other package managers remain model-owned in fg-109 D1 | done (#444, `351aa510`) |
| D9 | Priority merge queue for concurrent pending merges (fg-36c1 serializes with a per-project advisory lock) | fg-36c1 | Reliability | fg-36c: DB-backed `merge_queue`, priority order, stale-lease reclaim and a drain route | done |
| D10 | Post-merge smoke verification, rollback/revert and owner notification | fg-36c1 | Reliability | fg-36d1 covers provider-check verification, incidents and owner notification; fg-36d2 adds the provider revert PR/MR, ticket reopen and rollback notification | done |
| D11 | Per-project required-check configuration (`projects.checks_required`) instead of the process-level `MERGE_REQUIRED_CHECKS` | fg-36c1 | Reliability | fg-36c: `projects.merge_method`, `merge_require_checks`, `merge_checks_required`; env remains the direct-call fallback | done |
| D12 | Reconcile a confirmed merge whose queue row was not recorded (`merged_pending`) | fg-36c | Operations | `fg-68` confirms an expired `merging` row with the provider: a real merge is recorded (and the ticket finalized when awaiting approval), an unmerged attempt fails, a read error retries | done (#343) |
| D13 | Command/deploy-preview smoke verification after merge | fg-36d1 | Reliability | Split: `fg-114` polls a project deployment environment after the merge checks; `fg-115` runs a project smoke command in the sandbox | done (fg-114 #456, `09e711e1`; fg-115 #460, `93cfe2f8`) |
| D14 | Automatic merge-queue worker, retry/backoff and stale-approval supersede (salvaged from #321) | fg-36c2 (#321, superseded by #319) | Reliability | GitHub issue #330: `fg-73` adds the opt-in interval worker, `fg-77` closes the stale-approval supersede (#372) and `fg-82` adds bounded retry/backoff (#385); keep the manual process route | done (#385) |
| D15 | Verification sweep throughput (default 20 rows per 300s against a 900s deadline) | fg-36d1 | Reliability | `fg-69` drains up to `MERGE_VERIFY_MAX_BATCHES` full batches per tick (default 5, clamped 1–20) instead of one | done (#349) |
| D16 | Confirm the revert PR/MR merged and close/complete the incident | fg-36d2 | Operations | `fg-67` reconciles active incidents on the post-merge sweep: a merged revert closes the incident, a closed revert returns it to `open` | done (#338) |
