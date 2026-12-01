# 03 — Implementation (fg-32)

> **Owns:** work order, per-file changes, verification matrix, results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status (`00`).

## Plan (original; plan merged in #104)

> Phase 1 is implemented and dogfooded (2026-12-01); this checklist is kept for
> reference and the Results table below is authoritative. D18/D19 remain blocked
> on fg-31; D1-D5/D7 are cross-suite follow-ups. See the Deferred register in `00`.

- [ ] Implement the decided fix state: `review -> in_progress` + `review_state` (no new phase)
- [ ] Use the fg-31 `ticket_review_attempts` + `ticket_review_findings` schema; do not fork it
- [ ] Add `ticket_fix_requests` with `attempt_id`, branch, reviewed SHA, state, lease owner/expiry, attempts and last error
- [ ] Populate `tickets.branch_name` from the agent build path (post-PR update) and expose it via `Ticket.fromRow`; resolve from the PR head as fallback
- [ ] Define the fix-request creation contract (fg-31 calls the endpoint with `attempt_id`; idempotent)
- [ ] Define the structured findings contract and version it
- [ ] Define the fix queue/claim API with atomic locking, lease TTL and `POST /tickets/:id/fix/renew`
- [ ] Enforce one active fix request per ticket and `UNIQUE(attempt_id)`
- [ ] Add an explicit fixer-only allow path for fg-33's publish-evidence `startRun` guard; require a claimed fix request, matching branch and `reviewed_sha`, and keep the normal build start refused (FR13)
- [ ] Implement the fixer harness run lifecycle: `startRun` with `purpose=fix`/`fix_request_id`/`base_sha=reviewed_sha`, checkpoints, heartbeat, `finishRun`, and the same-owner identity rule (FR13)
- [ ] Implement `FIX_LOOP_MODE=off|manual|auto` and `projects.fix_loop_mode` (decided)
- [ ] Add the human JWT path (`TICKET_STATUS_CHANGE`) and normalize `metadata.reason` / `metadata.feedback`
- [x] Set max rounds (2 fix rounds after round 0), `FIX_MAX_ATTEMPTS` (default 3) and the no-progress rule (fg-32d1/d2b/d1b: repeated critical findings or no new commit on `request_changes`; `remote_head_moved`, an empty diff or an identical verification fingerprint on `fix/fail`)
- [x] Propagate `FIX_WORKER_ENABLED` and `FIX_*` through `AgentConfig`, `agent/.env.example`, `agent/README.md` and `agent/docker-compose.yml` (PoolManager was removed in fg-54, so there is no API-side allowlist to update)
- [x] Implement phase-aware escalation (`review -> human_approval`, `in_progress -> review -> human_approval`, no-op in `human_approval`) and phase-history audit (fg-32d2b/D1: shared `FixEscalationService`, the attempt limit, the round cap and the reviewer/human `fix/escalate` route)
- [ ] Resolve `reviewed_sha` for manual requests (latest completed attempt, else PR head) and include `feedback` in the fix prompt
- [x] Make `fix/fail` reset to `queued` with `next_attempt_at` backoff; select only due queued rows; escalate at `FIX_MAX_ATTEMPTS` (fg-32d2b: `FixQueueService.fail`, unit + real-Postgres coverage)
- [ ] Keep the `review_state` cache consistent: `changes_requested` on requeue, `fixing` on claim, `fix_failed`/`escalated` on termination
- [ ] Add `FIX_WORKER_ENABLED` wiring for `FixTicketProcessor` on the worker runtime (option 1: shared identity; a dedicated fixer identity is deferred)
- [ ] Add `WorkspaceManager` support for checking out an existing PR branch pinned to `reviewed_sha`
- [ ] Add a fast-forward-only publish path; do not reuse `pushCommit()` for shared PR branches
- [x] Abort on `remote_head_moved` and never overwrite a human push (fg-32c1 publish; fg-32d1b escalates the first moved-head failure instead of retrying)
- [x] Add findings + previous verification to the fixer prompt (fg-32-d11: reviewed attempt verification + reviewed-run diff, phase-labelled and failure-first)
- [x] Route successful fixes back to `review` on the same branch/PR with the new SHA (fg-32d2a: `POST /tickets/:id/fix/complete`, idempotent by request id; unit + route + real-Postgres integration coverage)
- [x] Add human escalation when rounds are exhausted, progress stalls, or the branch moved (fg-32d1 round cap; fg-32d1b no-progress and `remote_head_moved`)
- [ ] Define the source-of-truth/update order between attempts, fix requests and ticket cache fields
- [ ] Define Phase 1 budgets (wall clock + diff caps) and record token/cost as dependent on fg-30 Phase 3
- [ ] Add migration + rollback for `ticket_fix_requests` and `projects.fix_loop_mode`
- [ ] Add OpenAPI/JSDoc, regenerate TS types, and validate responses
- [ ] Mount the review sub-router before generic `/tickets/:ticketId` handlers; keep `/agents/fix-queue` in the existing `/agents` router
- [ ] Add backend, agent and contract tests
- [ ] Add frontend unit/component tests for the review panel, manual request and escalation states
- [x] Dogfood reviewer -> fixer -> reviewer on a real PR before enabling auto mode
- [x] Keep the loop off by default until proven

## Per-file changes

To be filled in when implementation starts.

| File | Action | Change |
|---|---|---|
| | | |

## Dependencies

- fg-31, fg-30, fg-33

## Verification matrix (canonical)

One row per requirement from `01`. A requirement with no row is not done.

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | | | | |
| FR2 | | | | |
| FR3 | | | | |
| FR4 | | | | |
| FR5 | | | | |
| FR6 | | | | |
| FR7 | | | | |
| FR8 | | | | |
| FR9 | Backend | `fixRequestService.test.js`, `fixEscalationService.test.js`, `fixQueue.integration.test.js` | Round boundary (0/1/2, `FIX_MAX_ROUNDS=0`), phase-aware escalation, idempotent retry, real-PG cap escalation | `npm test -- fixRequestService.test.js fixEscalationService.test.js`; `npx jest --config jest.integration.config.js src/__tests__/integration/fixQueue.integration.test.js` |
| FR10 | Backend | `fixNoProgressService.test.js`, `fixRequestService.test.js`, `fixQueueService.test.js`, `fixQueue.integration.test.js` | Repeated critical findings / no new commit; moved remote / empty diff / identical verification twice; idempotent retry | `npm test -- fixNoProgressService.test.js fixRequestService.test.js fixQueueService.test.js`; `npx jest --config jest.integration.config.js src/__tests__/integration/fixQueue.integration.test.js` |
| FR11 | | | | |
| FR12 | | | | |
| FR13 | | | | |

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
| 2026-11-28 | `5177a80` | agent 1267 (10 skipped) | Fix runs fetch the active repo profile before claiming, use its sandbox image/services/environment/setup/verify commands/timeouts, record its id/version on the harness run, verify the repository binding (SSH, custom-port SSH and HTTPS), pre-validate the profile-compatible sandbox before claim and cap the budget at `max_round_minutes`. A transient fetch failure falls back to autodetection; an invalid, mismatched, mTLS or inapplicable profile skips the cycle without claiming. The post-clone cache generation can still fail at environment-open time (D16/fg-32d2); mTLS is handled by the D15 row below. |
| 2026-11-28 | `bcc8dc1` | agent 1277 (10 skipped) | Fix runs fetch the profile's mTLS client-certificate material before claim, require its host set to match the profile's declared `egress.mtls.hosts`, and apply it to the effective sandbox; a fetch, host-mismatch or apply failure skips the cycle without claiming. Production config resolution and the fail-closed compatibility factory are unit-covered. This closes D15. |
| 2026-11-29 | `52edca3` | backend 2239; real PG 17; agent 1285 (10 skipped) | Bounded fix rounds (FR9) and the reviewer/human escalation route. Round 0 is the initial review; `round >= FIX_MAX_ROUNDS` (default 2, 0..20) escalates instead of inserting a request, and a retry of the same attempt after the committed escalation is idempotent (detected from `ticket_phases` metadata). Manual requests are never capped. `FixEscalationService` is shared by the attempt limit, the cap and the route; it resolves the active request when `requestId` is omitted (or stale), rewrites only an active request and locks request -> ticket. The cap path now resolves/escalates before locking the ticket, so it cannot invert against a claim. `POST /tickets/:id/fix/escalate` is documented in the regenerated OpenAPI spec and frontend client. Round derivation from client input remains D18. |
| 2026-11-28 | `6f75cfd` | backend 2214, fixQueue integration 9/9 | The harness reaper completes active fix requests whose latest fix run recorded a head and is terminal or heartbeat-stale; a latest run with no head is an attempt marker and is skipped. The completion is pinned to the selected run id, so a newer attempt cannot be superseded by an older head. This recovers a completion lost to a worker restart and closes D14. |
| 2026-11-29 | `d9ed3f2` | backend 2225, fixQueue integration 13/13 | Review fix: recovery now runs **before** terminal-run reconciliation and `reconcileRun()` excludes `purpose='fix'` from adoption/release, so a published fix run cannot be adopted into `review` before D14 completes it. The recovery selects on `phase='in_progress'` (not `status`), repairing tickets an older sweep already adopted; skipped recoveries record `last_error` and yield their queue position. Reaper-level real-DB tests cover both the ordering and the adopted-ticket repair. D14 stays closed. |
| 2026-11-29 | `a4aa592` | backend 2225, fixQueue integration 15/15 | Review fix: a fix run owned by an active request (`queued`/`claimed`/`fixing`) is excluded from `needs_operator`, so the normal `fix/fail` requeue does not page an operator; a `dead_letter` run or a terminal request still does. The recovery query also skips a legacy `status='done'` row. Real-DB tests cover the requeued attempt (`needsOperator=0`) and the dead-letter hold. |
| 2026-11-29 | `2a8b8b0` | backend 2249, fixQueue integration 18/18 | Review nits: pin the recovery query's `t.status <> 'done'` exclusion, assert the two recovery metric names/values, and add the terminal-request `needs_operator` branch with a real-DB test. |
| 2026-11-29 | `05e4242` | backend 2274; real PG 26; agent 1287 (10 skipped) | FR10 no-progress. `request_changes` escalates (`reason=no_progress`) when the re-review is still at the fixer base SHA (`no_new_commit`) or the critical `finding_key` set is unchanged (`repeated_critical_findings`). `fix/fail` escalates on the first `remote_head_moved` or empty publish, and on the same verification fingerprint twice (`verification_unchanged`), instead of consuming the attempt budget. Both use the shared phase-aware escalation, record the detail/kind, and keep the same-attempt retry idempotent. The reviewer path re-checks the locked ticket phase and reviewed SHA (a null legacy cache is allowed), the fix worker hashes the command/output fingerprint for post-fix and pre-prompt install failures, and the new response fields are in the regenerated OpenAPI spec/frontend client. Reviewer-verification structured comparison and lost-fingerprint recovery remain D19/D20. |
| 2026-11-29 | `c8103cbb` | agent 1290 (10 skipped) | Build commits carry `Vibecode-Agent-Id`/`Vibecode-Agent-Attempt` trailers. A diverged remote branch is only replaceable when every commit above the base belongs to this runtime; another/stale runtime or a legacy untrailered commit gets `remote_head_moved`, while a same-runtime retry still replaces its previous attempt. The build and fix workspaces set the owner; the human-below-agent, other-runtime, legacy and same-runtime cases are covered. This closes D13. |
| 2026-11-29 | `79222975` | agent 1294 (10 skipped) | Review fix: only the final non-blank paragraph is treated as the trailer block, so trailer-like prose earlier in a human message no longer counts and an injected fake trailer before the real final block no longer blocks a same-runtime retry. New commits use `agent+<runtimeId>@vibecode.ai` so pre-d13 agents fail closed. Added no-owner, missing/malformed-attempt and fix-commit trailer coverage. |
| 2026-11-29 | `5c70d012` | agent 1294 (10 skipped) | Pin the rolling-deploy identity: the replacement and fix-commit tests assert author and committer are `agent+7@vibecode.ai`. |
| 2026-11-29 | `f7e7455d` | backend 2275; fixQueue integration 22/22; agent 1295 (10 skipped) | The fix-queue row for a ticket now carries the latest terminal fix run's `verification.result` output (failed commands preferred, per-output truncation) and `diff.collected` summary. The agent maps them into `FixClaim.previousVerification`/`previousDiffSummary`, so the fix prompt includes the previous attempt's evidence. Queue, real-PG and worker-prompt tests cover it. This closes D11. |
| 2026-11-29 | `37efe3b2` | backend 2278; fixQueue integration 23/23; agent 1295 (10 skipped) | Review fix: the queue now uses the reviewed attempt's `verification` JSONB and the terminal build/fix run at `fr.reviewed_sha` for the diff, so a first fix has evidence too; the fix-run events are the fallback. Failures are filtered before the 10-item cap, labels include the phase, the deleted queue-validation test is restored, and the 03 checklist item is marked done. |
| 2026-11-29 | `babf2d6d` | backend 2279; fixQueue integration 23/23; agent 1295 (10 skipped) | Review nit: a separate `installs` array is normalized before `commands` with an `install` phase, so a `{installs:[fail], commands:[pass]}` attempt keeps the install failure. Unit coverage added. |
| 2026-11-29 | `43f70d97` | backend 2314; fixQueue integration 24/24; agent 1301 (10 skipped) | `fix/fail` accepts the attempt the worker started. A stale retry against a queued request or a same-runtime re-claim returns `alreadyRecorded`/`stale_attempt` without spending the new attempt; older callers that omit it keep the previous 4xx behavior only while the request is queued/unowned (a same-runtime re-claim can still consume the new attempt in a mixed-version fleet). The worker sends and retains the attempt for deferred retries; unit, real-PG reclaim/queued-retry and agent API/pending tests cover it. This closes D17. |
| 2026-11-30 | `f37522b1` | backend 2317; fixQueue integration 25/25; agent 1301 (10 skipped) | Review nits: ownership is checked before the stale no-op, so another runtime's claim stays a 403 and does not leak `last_error`/feedback; a queued lost-response retry is pinned by a unit and real-PG test; an attempt ahead of the recorded count is a 400; deferred-retry agent tests assert the same attempt; the generated frontend client and the mixed-version wording are refreshed. |
| 2026-11-30 | `9dd3f9a8` | agent 1302 (10 skipped); no backend change | D8: `FIX_LEASE_SECONDS` optionally shortens the agent's fix claim lease for faster crash recovery. It is validated at construction (60..budget + 10 min) and can never exceed the derived lease. Compose/env/README/design propagation added. |
| 2026-11-30 | `48c40910` | agent 1304 (10 skipped); no backend change | D8 review fix: a background heartbeat renews the claim every `max(15s, lease/3)` for the whole attempt (clone, session, verification, publish), so a shorter lease cannot expire mid-session and hand the request to a second worker. The heartbeat stops with the attempt, so crash recovery still follows the configured lease. Processor test blocks in the session until two heartbeats arrive and asserts no renewals after return; a worker test pins the interval formula. Rebased onto `501eccea`: agent 1306 (10 skipped). |
| 2026-11-30 | `12acf293` | agent 1303 (10 skipped); no backend change | D16: a setup failure after `claimFix` (workspace/sandbox preparation) now calls `fix/fail` instead of holding the claim until the lease expires, and a sandbox-open `IOException`/cache-preparation failure is pinned as the existing `FAILED` → requeue path. The attempt is not refunded, so a persistently broken sandbox escalates at the round cap instead of looping. D6 is closed as already implemented by the fg-33 `startRun` fixer allow-path and its test. |
| 2026-11-30 | `930b5bd6` | backend 2367; fixQueue integration 26/26 | D20: the FR10 "verification failed identically twice" comparison falls back to the latest failed `harness_runs` row that finished before the current claim when the previous `fix/fail` never committed. The run row is written by `finishRun` before the fail call, so a restart no longer needs three attempts to detect the repeat. Unit and real-PG lost-fail/reclaim coverage added. |
| 2026-11-30 | `fcc0dd32` | backend 2368; fixQueue integration 27/27 | D20 review fix: a run only proves a lost attempt when `run.attempt > request.attempts`; otherwise the recorded `last_error` wins. This keeps the old comparison when an attempt's `finishRun` failed but `fix/fail` landed, so an older run cannot mask a newer recorded fingerprint. Unit and real-PG coverage for the newer-`last_error` case. Rebased onto `072fbb79`: backend 2404; fixQueue integration 27/27. |
| 2026-12-01 | n/a (pilot) | backend 2404; agent 1306; pilot gtd#28 | Dogfooded the human reviewer -> fixer -> reviewer loop on the disposable pilot: ticket 28 in `review` -> `request-changes` with feedback -> fix request `f829af01` claimed by runtime 55 -> sandbox + model session + `npm test` -> fast-forward commit `856f3d2` (D13 trailer) -> ticket back to `review` with `reviewed_sha=856f3d2` -> second review transitions to `human_approval`. The worker added `test/theme.test.js` as requested; one PR, one branch, no lease left. The image was built from the merged state on the D8 branch (`501eccea` + #310), so D20/#312/#313 were not in it. |
