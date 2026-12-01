# 03 — Implementation (fg-63)

> Requirements, assumptions and change impact live in
> `01_ARCHITECT_REQUIREMENT.md`; the design and failure analysis live in
> `02_ARCHITECT_DESIGN.md`; status and deferred scope live in
> `00_ARCHITECT_CHECKLIST.md`.

## Work order

Eight implementation lanes, each within the repo's 8-file/400-line review
budget. The planning suite itself is documentation; the cap applies to these
code lanes. Phase A1/A2 can merge without exposing the receiver; B1a/B1b add
verification; B2a adds the delivery-service core, B2b the HTTP route plus
ticket application and B2c the deferred hardening/docs; C adds the fix handoff
and notifications.

| Phase | Scope | Files | Est. lines | Exit |
|---|---|---|---|---|
| A1 | Migration 069, secret storage/service and migration/service tests | 6 | ~285 | Secret service stores/reads metadata for two providers; no HTTP routes yet |
| A2 | `:provider` rotate/read routes, controller/validator, route and per-provider service tests, OpenAPI spec | 6 | ~395 | Owner rotates/reads metadata over HTTP; no receiver yet |
| B1a | Contract + GitHub/GitLab verification/normalization and fixtures | 5 | ~400 | GitHub/GitLab signatures and draft mapping are unit-tested |
| B1b | Forgejo/Gitea event names, review verdict, draft/edit fixtures | 2 | ~312 | Forgejo/Gitea fixtures match the real 9.0.3 payloads |
| B2a | Delivery-service core: resolve/verify/parse/normalize, delivery audit/idempotency, `supportsWebhookIngestion` gate | 2 | ~399 | Signed deliveries are verified and audited; route and ticket application next |
| B2b | Raw-body mount, receiver route/controller, repository/ticket binding, `pr_state` ordering, env validation | 8 | ~400 | Signed fixtures apply `pr_state`; unsigned/other-repo requests do nothing |
| B2c | Deferred B2a cases: undecryptable/unknown, delivery-id fallback, `_finish`/second-read DB failures, 401 no-row assertions, GitLab path, stale-received (D11) and env docs | 4 | ~120 | Hardening and docs after the receiver/binding |
| C | Changes-requested handoff, notification type/service, retry/ordering edges, Forgejo smoke | 4 | ~300 | Human verdict starts a fix only under policy; merge/close notify |

B2 was split after the full receiver (service, route, binding and tests)
crossed 400 lines: B2a is the service core, B2b the HTTP route plus repository/ticket binding
and B2c the deferred hardening/docs. This keeps B2a at 2/~399, B2b at 8/~400 and B2c at 4/~120.
The cases moved out of B2a are the undecryptable-secret/unknown-provider assertions, the
delivery-id fallback, DB `_finish`/second-read failures, 401 no-row assertions, the GitLab service
path, stale-received behavior (D11) and the env docs. FR6 stays open until phase C;
A1/A2/B1a/B1b/B2a/B2b/B2c ship the `pr_state` path and audit only.

## Per-file changes

| File | Action | Phase | Change |
|---|---|---|---|
| `backend/src/migrations/069_git_webhooks.sql` | CREATE | A1 | Secret columns, delivery table, `git_review` notification type |
| `backend/src/migrations/069_git_webhooks_rollback.sql` | CREATE | A1 | Drop the table/columns; keep the extended notification check |
| `backend/src/migrations/apply.js` | MODIFY | A1 | Register 069 |
| `backend/src/services/GitProjectService.js` | MODIFY | A1/B1a | `rotateWebhookSecret`, `getWebhookInfo`; A1 URL derivation, B1a `supportsWebhooks` gate |
| `backend/src/controllers/gitController.js` | MODIFY | A2/B2b | Secret/read handlers and the receiver handler |
| `backend/src/api/git.js` | MODIFY | A2/B2b | Owner `/:provider` routes plus the public receiver route |
| `backend/src/__tests__/gitWebhooks.test.js` | CREATE | A1/A2/B2a/B2b/C | Service coverage: secret rotation/read, per-provider storage, verification/audit/idempotency, binding, state, handoff, notifications |
| `backend/src/providers/git/GitProvider.js` | MODIFY | B1a | Document/validate the optional webhook methods and capability flag |
| `backend/src/providers/git/github.js` | MODIFY | B1a | `verifyWebhook`, `normalizeWebhookEvent` (draft flag, `review.commit_id`) |
| `backend/src/providers/git/forgejo.js` | MODIFY | B1b | `verifyWebhook`, `normalizeWebhookEvent` (Gitea/Forgejo event names, draft/edit, `review.type`) |
| `backend/src/providers/git/gitlab.js` | MODIFY | B1a | `verifyWebhook`, `normalizeWebhookEvent` (draft/work-in-progress, last commit) |
| `backend/src/__tests__/gitWebhookRoutes.test.js` | CREATE | A2/B2b | Secret/read route coverage plus the raw-body receiver route |
| `backend/src/validators/git.js` | MODIFY | A2 | `:provider` path validation |
| `backend/src/api/openapi-generated.json` | MODIFY | A2 | Regenerate the tracked spec for the two routes |
| `backend/src/__tests__/gitWebhookProviders.test.js` | CREATE | B1a | GitHub/GitLab fixtures/signatures/draft opens-syncs |
| `backend/src/__tests__/gitWebhookForgejo.test.js` | CREATE | B1b | Forgejo/Gitea fixtures: `pull_request_sync`, `edited` draft, `review_rejected`, top-level `commit_id`/`review.type` |
| `backend/src/index.js` | MODIFY | B2b | `express.raw` mount for `/api/v1/git/webhooks` before `express.json` |
| `backend/src/services/GitWebhookService.js` | CREATE | B2a/B2b/C | B2a resolve/verify/parse/normalize/audit; B2b binding/state; C handoff |
| `.env.example` | MODIFY | B2c | `GIT_WEBHOOKS_ENABLED`, `GIT_WEBHOOK_BASE_URL` |
| `README.md` | MODIFY | B2c | Backend env table entries |
| `backend/src/utils/envValidation.js` | MODIFY | B2b | Validate `GIT_WEBHOOKS_ENABLED` and `GIT_WEBHOOK_BASE_URL` |
| `backend/src/services/NotificationService.js` | MODIFY | C | `git_review` type and `createForGitEvent` |
| `backend/src/__tests__/integration/gitWebhookMigration.test.js` | CREATE | A1/C | Real-DB apply: columns/table/unique, git_review row, rollback keeps row/check |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend route/service | `backend/src/__tests__/gitWebhooks.test.js`, `gitWebhookRoutes.test.js` | service stores/reads one provider; owner rotates/reads over HTTP; member and non-owner project admin refused; GitHub + Forgejo secrets independent; secret absent from GET | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/gitWebhookRoutes.test.js` |
| FR2 | Backend route/provider | `backend/src/__tests__/gitWebhookProviders.test.js`, `gitWebhookForgejo.test.js`, `gitWebhooks.test.js` | valid GitHub/Forgejo/GitLab signatures pass; missing/wrong signature 401; unsupported/local 401; invalid JSON 400 `failed`; >1 MiB 413; undecryptable secret/unknown provider/GitLab service path are B2c-owned | `cd backend && npx jest src/__tests__/gitWebhookProviders.test.js src/__tests__/gitWebhookForgejo.test.js src/__tests__/gitWebhooks.test.js` |
| FR3 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | `received`/`ignored` duplicate returns the stored outcome with no second row/write; `failed` row reprocesses; DB error 500 is B2c-owned | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR4 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | other repository/project ignored; two providers cannot cross-match; ambiguous branch ignored; URL/branch match applies | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR5 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | `pr_state` open/draft/close/merge mapping; status/phase/review_state unchanged; separate from the changes-requested handoff | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR6 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | changes-requested calls the fix services under manual/auto; `off` no request; approval/comment no request; review commit used when the PR head advanced; handoff makes no provider call; notification failure rolls back and retry succeeds; status/phase/review_state change only here | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR7 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | merge/close/changes-requested create one project-audience `git_review` notification with no secret/payload; ignored handoffs still notify once and assert `payload.reason`; no state/fix write | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR8 | Backend/migration | `backend/src/__tests__/integration/gitWebhookMigration.test.js`, `gitWebhooks.test.js` | real-DB apply: delivery fields/outcomes, no raw-body column, unique `(repo_id, delivery_id)`; rollback drops table/columns while keeping the `git_review` row/check | `cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookMigration.test.js --runInBand` |
| NFR1 | Backend route | `backend/src/__tests__/gitWebhooks.test.js` | 1 MiB+ body 413 before parse; bad signature never parses/applies; constant-time helper used; malformed JSON only after verification | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR2 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | older non-terminal ignored; newer terminal merge/close wins; duplicate id idempotent (including in-flight `received`); body-hash fallback is B2c-owned | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR3 | Backend unit | `backend/src/__tests__/gitWebhooks.test.js` | no provider fetch on either path; missing secret 401; undecryptable secret and DB `_finish`/second-read failures are B2c-owned | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR4 | Backend unit | `backend/src/__tests__/gitWebhooks.test.js`, `gitWebhookProviders.test.js`, `gitWebhookForgejo.test.js` | secret/signature/raw body absent from logs, errors, notifications and rows | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/gitWebhookProviders.test.js src/__tests__/gitWebhookForgejo.test.js` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhooks.test.js
cd backend && npx jest --config jest.integration.config.js src/__tests__/integration/gitWebhookMigration.test.js --runInBand
cd backend && npx jest src/__tests__/gitWebhookRoutes.test.js
cd backend && npm test
cd backend && npm run lint
cd backend && npm run test:integration
```

Phase A1 runs the migration/service tests; A2 adds route/spec tests; B1 adds
provider tests; B2 adds receiver/raw-body tests; C adds handoff/notification/
Forgejo smoke. The full backend suite runs at the end of every phase.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | reviewer | 1. 00 duplicated FR/NFR, assumptions and change impact, diverging from 01. 2. Status/phase “never changes” contradicted the FR6 fix transition. 3. NFR3 said no provider I/O while `createOrEnsure` resolves the PR head over HTTP. 4. Secret/receiver routes had no provider discriminator for multiple connected providers. 5. The 069 rollback could not restore the old notification check with `git_review` rows. 6. Phase B exceeded the 8-file lane cap. 7. Draft PRs mapped to `open`. 8. The plan referenced a nonexistent `gitConnections.test.js`. 9. The review record was pending. | 1. Requirements/assumptions/change impact moved to `01`; `00` links. 2. FR5 scoped to `pr_state`; FR6 documents the fg-32 transition. 3. Handoff passes a precomputed `branchResolution` to `createOrEnsureWithClient`; no provider call, with a test. 4. `:provider` added to secret/read/receiver routes and two-provider tests. 5. Non-destructive rollback keeps the extended check and rows; rollback test inserts a `git_review` row. 6. Phase B split into B1 (5 files) and B2 (8 files). 7. Draft flags mapped for all providers with draft fixtures. 8. Nonexistent path removed; env docs added. 9. This record. | requested |
| 1 | reviewer | Residual: (1) A3 still said `pr_state` was the only ticket column while FR6 changes status/phase; (2) notification retry after a committed handoff would hit `ticket_not_in_review`; (3) reviewed SHA could be the newer PR head instead of `review.commit_id`. Non-blocking: Forgejo event names/fields, FR7/FR1 wording, round source, lane line estimates, decision 6. | 1. A3 now scopes direct writes to `pr_state` and gives the fg-32 transition to fg-32. 2. Notification is inserted in the same transaction as the state/fix change, so a failure rolls back and retry re-runs the event. 3. `reviewedSha` is distinct from `headSha`, uses `review.commit_id`, and a review-on-older-commit test is required. 4. Forgejo/Gitea names (`pull_request_sync`, `edited`, `review_rejected`, `review.type`) and draft/edit fixtures are in B1b/D9. 5. FR1/FR7 response/payload wording aligned. 6. Round uses the latest completed attempt, matching `resolveManual`. 7. Estimates added and B1 split; decision 6 remains for operator confirmation. | this PR (#299) |
| 2 | reviewer | Non-blocking: (1) ignored changes-requested notifications were underspecified; (2) delivery-id fallback wording differed between 01/02; (3) Forgejo/Gitea reviewed-SHA field was described as `review.commit_id`; (4) the verification block omitted `gitWebhookForgejo.test.js`; (5) decisions 1–6 were still proposed. | 1. Ignored `fix_loop_off`/`missing_review_head`/`ticket_not_in_review` paths now notify once with the reason and are tested. 2. Both documents use `sha256(rawBody)` only. 3. Forgejo/Gitea use the top-level `commit_id`; B1b/D9 lock it. 4. The Forgejo test is in the command block. 5. Decisions 1–6 were marked confirmed without an explicit operator answer; reverted to Proposed pending answers. | this PR (#299) |
| 3 | reviewer | Blocking process: decisions 1–6 were marked confirmed without an explicit operator answer; the docs-only lane exemption (decision 6) needs the operator’s actual answer. Non-blocking: notification reason payload was undefined; PR line count was stale. | 1. The operator answered all six decisions through the session questionnaire; the exact selections are quoted in `00` → Operator answer record, and decision 6 records the docs-only exemption. 2. `reason` added to the notification payload and the FR7 test asserts it. 3. The PR body line count is refreshed to the final diff. | this PR (#299) |
| 4 | reviewer | Blocking process: the plan claimed explicit answers without quoting them, so the decisions were not auditable. Non-blocking: FR7’s notification wording omitted `reason`. | 1. `00` now quotes the operator’s six selections in the Operator answer record and the Answer column. 2. FR7 now names `reason` alongside provider, URL and state/action. | this PR (#299) |
| 5 | reviewer | A1 blocking: the migration test only read SQL text instead of applying/rolling back on a real database; the A1 review was not recorded. Non-blocking: phase labels still said A; `getWebhookInfo` project asymmetry; A2 URL derivation must use the trusted-proxy policy. | 1. Replaced the text test with a real-PG integration test that applies 069, asserts the columns/table/unique constraint, inserts a `git_review` row, runs the rollback and asserts the row/check survive while the table/columns are gone. 2. This round records the A1 review. 3. Migration/apply rows now say A1. 4. The asymmetry and trusted-proxy rule are documented in `02`. | this PR (#303) |
| 6 | reviewer | A2 blocking: the A2 independent review was not recorded; `gitWebhookRoutes.test.js` asserted a request-derived `http://` base URL, so the suite failed when the supported `GIT_WEBHOOK_BASE_URL=https://hooks.example.com` was set. Non-blocking: `00` still said "A1 `4ad8a21b`; A2 next" with the A1 branch/date; the two-provider test mocked one secret for both providers and never tested a non-owner project admin; the unused `encrypt` import made the "31 pre-existing warnings" note wrong; the tracked frontend client is behind the spec; `.env.example`/`README` still need `GIT_WEBHOOK_BASE_URL`, and the fallback reads only `Host`, not `X-Forwarded-Host`. | 1. This round records the A2 review. 2. The route test now clears and restores `GIT_WEBHOOK_BASE_URL` in `beforeEach`/`afterEach` and adds a case asserting the configured value wins; the full suite passes both with and without the env. 3. `00` now points at A2 `5ce835a5`, the A2 branch and 2026-11-30. 4. Added a service-level test with a stateful store keyed by provider plus the `project_admin` case in the refusal test, so the matrix claim is substantiated without a real DB. 5. Removed the import. 6. Recorded the client refresh as D10 (unused until D2; keeps the lane under the cap). 7. The B2 row names both env vars and `02` states that production must set `GIT_WEBHOOK_BASE_URL` because the fallback ignores `X-Forwarded-Host`. | this PR (#306) |
| 7 | reviewer | B1a blocking: the PR conflicted with master in `GitProvider.js` (#308 added `branchUpdate`/`supportsBranchUpdate` while this PR added `webhooks`/`supportsWebhooks`), and the B1a independent review was not recorded. Non-blocking: GitHub tests lacked `reopened`, `ready_for_review` and non-draft `synchronize`; GitLab lacked the legacy `work_in_progress` case and the `merge_request.last_commit.id` fallback (an empty `object_attributes.last_commit` object did not fall back); the gate test covered both methods missing but not one; `00` still named the A2 branch; the B1a estimate still said 4/~250; the `GitProjectService` gate change was listed only under A1; Forgejo/Gitea advertise `supportsWebhooks` before B1b adds their methods, so the receiver must gate on `supportsWebhookIngestion`. | 1. Rebased onto `a0d7b83a`, keeping `branchUpdate = false`/`supportsBranchUpdate` and `webhooks = true`/`supportsWebhooks` (GitHub keeps `branchUpdate: true`, local keeps `webhooks: false`); `git merge-tree` against `origin/master` is clean and the full suite reran. 2. This round records the B1a review. 3. Added the missing GitHub/GitLab cases, the `work_in_progress` flag, the `merge_request.last_commit.id` fallback (and fixed the empty-object fallback), and single-method gate cases. 4. `00` now names the B1a branch and commit, the work-order row says 5/~400, and the service row is A1/B1a. 5. `02` and the B2 row state that ingestion gates on `supportsWebhookIngestion`, not the flag alone. | this PR (#312) |
| 8 | reviewer | B1b blocking: (1) an `issue_comment` with event type `pull_request_comment` (a normal PR conversation comment) normalized as a commented review with null PR identity, polluting delivery/audit; (2) an `edited` event on a closed/merged PR normalized to `open`, which would regress a terminal `pr_state` under the B2 ordering rule (NFR2). Non-blocking: the `work_in_progress` branch was untested, the real `X-Forgejo-Event: pull_request_comment` review path was untested, the last test mutated the shared `repository` fixture, `00` said "C next", the `03` Results table had a blank line and no EOF newline, `02` still said "before B1b adds their methods", and the `00` date was stale. | 1. `issue_comment` returns null before review handling, and `pull_request_comment` is accepted only from the event header (comment-only review), not the event type; added conversation-comment and comment-review tests. 2. `pullRequestState` returns null for open/sync actions when `state='closed'` or `merged`; added closed/merged edit and sync tests, and the explicit `closed` action still reports the terminal state. 3. Covered `work_in_progress=true`, cloned the repository fixture, and refreshed the `00`/`02`/`03` rows and dates. | this PR (#314) |
| 9 | reviewer | Non-blocking: (1) the `REVIEW_EVENT_DECISIONS[eventHeader]` fallback was not isolated because the comment-review test also set the event type and `review.type`, so removing the fallback would still pass; (2) `02` said a conversation comment writes "no delivery/audit row" while FR8 requires every accepted delivery to be auditable, leaving B2 without one rule; (3) the "legacy" `work_in_progress` wording needed to say it applies to older Gitea/Forgejo servers because 9.0.3 only sends `draft`. | 1. Added a case with `X-Forgejo-Event: pull_request_comment`, an empty event type and no `review.type`, so the header fallback is the only source. 2. FR8 and `02` now record a signature-valid unsupported event as `ignored` with `error_code='unsupported_event'`; only a bad signature or oversized body writes no row, and invalid JSON records `failed`. 3. Qualified the `work_in_progress` rows and the test comment as older Gitea/Forgejo (and GitLab) servers before `draft`. | this PR (#314) |
| 10 | reviewer | B2a blocking: (1) a duplicate `received` delivery was reprocessed and could be overwritten, breaking the at-most-once contract; only `failed` may retry; (2) `.env.example` set `GIT_WEBHOOKS_ENABLED=true` despite the production opt-in claim, and `parseEnabled` compared `NODE_ENV` case-sensitively. Non-blocking: missing tests for an undecryptable secret, failed retry, DB 500, unknown provider, delivery-id fallback and the GitLab path; `00` still named the B1b branch; the dropped env validation had no owner; the real Forgejo smoke was attributed to B2a; missing trailing newline. | 1. Duplicates return the stored outcome unless it is `failed`; added received/failed/invalid-JSON duplicate tests. 2. Commented the example flag, documented the development-mode Compose caveat, and lower-cased `NODE_ENV`; added case tests. 3. Kept the blocking duplicate/env tests and moved the non-blocking rejection, DB, GitLab, fallback and stale-received cases to B2c so B2a stays at 2/399; moved the env docs there too, restored normal service spacing, assigned env validation to B2b, fixed the branch/smoke attribution and the trailing newline. | this PR (#320) |

Non-blocking review items are addressed in `01`/`02`: malformed-body behaviour
is one rule (400 + `failed`, no ticket), conflict classification is explicit,
the handoff uses the review commit or cached SHA, Forgejo event names/fields are
covered in B1b + D9 with polling fallback, FR1/FR7 response and payload shapes
are aligned, the round uses the latest completed attempt, env files are in B2,
the connect-permission audit is corrected, and the delivery-id fallback is
documented.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-11-29 | `a7cd99f` | Backend unit 180 suites / 2306 tests; integration 26 suites / 214 tests (1 skipped); lint 0 errors | A1: migration 069, encrypted per-provider secret service, service tests and a real-DB migration/rollback test pass. A2 routes are next. |
| 2026-11-30 | `5ce835a5` | Backend unit 182 suites / 2374 tests; integration 26 suites / 218 tests (1 skipped); contract 39 | A2: `:provider` rotate/read routes, owner/super-admin gate, hermetic base-URL tests, service-level per-provider storage, member/project-admin refusal, regenerated OpenAPI spec. |
| 2026-11-30 | `c42a09cc` | Backend unit 184 suites / 2411 tests; integration 26 suites / 218 tests (1 skipped); contract 39; lint 0 errors | B1a: optional webhook contract (`supportsWebhooks`, `supportsWebhookIngestion`, shared HMAC/token helpers); GitHub `X-Hub-Signature-256` and GitLab `X-Gitlab-Token` verification; GitHub/GitLab draft, merge/close and review normalization with `review.commit_id`/last commit as `reviewedSha`; secret rotation gates on `supportsWebhooks`. |
| 2026-12-01 | `2a015c84` | Backend unit 185 suites / 2418 tests; integration 26 suites / 218 tests (1 skipped); contract 39; lint 0 errors; real Forgejo 9.0.3 webhook smoke | B1b: Forgejo/Gitea signature verification and normalization for open/draft/edit/sync/merge/close and rejected/approved/comment reviews. Real 9.0.3 payloads confirmed `X-Forgejo-Event: pull_request_rejected`/`pull_request_approved`, event types, `pull_request` + `edited` draft, `pull_request` + `event-type: pull_request_sync`, and an empty top-level `commit_id` on reviews (receiver falls back to `tickets.reviewed_sha`). |
| 2026-12-01 | `776f2ff0` | Backend unit 187 suites / 2450 tests; integration 27 suites / 225 tests (1 skipped); contract 39; lint 0 errors | B1b review fixes: ignore `issue_comment` conversation comments, keep comment-only reviews on the `pull_request_comment` event header, and never reopen a closed/merged PR from a late edit/sync. |
| 2026-12-01 | `0970e02a` | Backend unit 187 suites / 2450 tests; lint 0 errors (test-only change; integration/contract unchanged from `776f2ff0`) | B1b nits: isolate the event-header review fallback, and align the unsupported-event audit rule and the older-server `work_in_progress` wording. |
| 2026-12-01 | `d011eb4e` | Backend unit 187 suites / 2456 tests; integration 27 suites / 225 tests (1 skipped); contract 39; lint 0 errors | B2a: delivery-service core verifies the provider signature over the raw body, parses only after verification, normalizes, audits every accepted delivery idempotently, records invalid JSON as `failed`, unsupported events as `ignored`, and gates on `supportsWebhookIngestion`; env docs added. HTTP route and ticket binding are B2b. |
| 2026-12-01 | `38cfd1c8` | Backend unit 187 suites / 2457 tests; integration 27 suites / 225 tests (1 skipped); contract 39; lint 0 errors | B2a review fixes: dedupe in-flight `received` deliveries, retry only `failed`, lower-case `NODE_ENV`, and keep the blocking duplicate/env tests in a 2-file/399-line lane; the non-blocking rejection/DB/GitLab/fallback/stale-received cases and env docs move to B2c. |
| 2026-12-01 | `50128bfc` | Backend unit 189 suites / 2510 tests; integration 27 suites / 225 tests (1 skipped); contract 39; lint 0 errors | B2b: raw-body mount before `express.json`, public receiver route/controller, repository binding, URL/unique-branch ticket matching, event-time ordering, `pr_state` application, review audit and `GIT_WEBHOOKS_ENABLED`/`GIT_WEBHOOK_BASE_URL` validation. |
