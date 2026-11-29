# 03 — Implementation (fg-63)

> Requirements, assumptions and change impact live in
> `01_ARCHITECT_REQUIREMENT.md`; the design and failure analysis live in
> `02_ARCHITECT_DESIGN.md`; status and deferred scope live in
> `00_ARCHITECT_CHECKLIST.md`.

## Work order

Four implementation lanes, each within the repo's 8-file/400-line review budget.
The planning suite itself is documentation; the cap applies to these code lanes.
Phase A can merge without exposing the receiver; B1/B2 add verification and the
receiver; C adds the fix handoff and notifications.

| Phase | Scope | Files | Exit |
|---|---|---|---|
| A | Migration 068, secret storage, `:provider` rotate/read routes, service/controller helpers | 7 | Owner rotates/reads metadata for two providers; no receiver yet |
| B1 | Provider verification/normalization and fixtures | 5 | GitHub/Forgejo/GitLab signatures and draft mapping are unit-tested |
| B2 | Raw-body mount, receiver route/controller, delivery service, env docs | 8 | Signed fixtures apply `pr_state`; unsigned/other-repo requests do nothing |
| C | Changes-requested handoff, notification type/service, retry/ordering edges, Forgejo smoke | 5 | Human verdict starts a fix only under policy; merge/close notify |

FR6 stays open until phase C; A/B1/B2 ship the `pr_state` path and audit only.

## Per-file changes

| File | Action | Phase | Change |
|---|---|---|---|
| `backend/src/migrations/068_git_webhooks.sql` | CREATE | A | Secret columns, delivery table, `git_review` notification type |
| `backend/src/migrations/068_git_webhooks_rollback.sql` | CREATE | A | Drop the table/columns; keep the extended notification check |
| `backend/src/migrations/apply.js` | MODIFY | A | Register 068 |
| `backend/src/services/GitProjectService.js` | MODIFY | A | `rotateWebhookSecret`, `getWebhookInfo` for an explicit provider, URL derivation |
| `backend/src/controllers/gitController.js` | MODIFY | A/B2 | Secret/read handlers and the receiver handler |
| `backend/src/api/git.js` | MODIFY | A/B2 | Owner `/:provider` routes plus the public receiver route |
| `backend/src/__tests__/gitWebhooks.test.js` | CREATE | A/B2/C | Route/service coverage: permissions, two providers, idempotency, binding, state, handoff, notifications |
| `backend/src/providers/git/GitProvider.js` | MODIFY | B1 | Document/validate the optional webhook methods and capability flag |
| `backend/src/providers/git/github.js` | MODIFY | B1 | `verifyWebhook`, `normalizeWebhookEvent` (draft flag) |
| `backend/src/providers/git/forgejo.js` | MODIFY | B1 | `verifyWebhook`, `normalizeWebhookEvent` (draft flag, review event) |
| `backend/src/providers/git/gitlab.js` | MODIFY | B1 | `verifyWebhook`, `normalizeWebhookEvent` (draft/work-in-progress) |
| `backend/src/__tests__/gitWebhookProviders.test.js` | CREATE | B1 | Fixtures/signature/normalization per provider, including draft opens/syncs |
| `backend/src/index.js` | MODIFY | B2 | `express.raw` mount for `/api/v1/git/webhooks` before `express.json` |
| `backend/src/services/GitWebhookService.js` | CREATE | B2/C | Resolve/verify/dedupe/match/apply, then the C handoff |
| `.env.example` | MODIFY | B2 | `GIT_WEBHOOKS_ENABLED`, `GIT_WEBHOOK_BASE_URL` |
| `README.md` | MODIFY | B2 | Backend env table entries |
| `backend/src/utils/envValidation.js` | MODIFY | B2 | Validate the boolean and URL env values |
| `backend/src/services/NotificationService.js` | MODIFY | C | `git_review` type and `createForGitEvent` |
| `backend/src/__tests__/gitWebhookMigrations.test.js` | CREATE | A/C | Table/columns, notification check and non-destructive rollback |
| `agent/docker-compose.sandbox.yml` | — | — | Not touched |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend route/service | `backend/src/__tests__/gitWebhooks.test.js` | owner rotates/reads one provider; member and non-owner project admin refused; GitHub + Forgejo secrets independent; secret absent from GET | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR2 | Backend route/provider | `backend/src/__tests__/gitWebhookProviders.test.js`, `gitWebhooks.test.js` | valid GitHub/Forgejo/GitLab signatures pass; missing/wrong signature 401; unsupported/local 401; invalid JSON 400 `failed`; >1 MiB 413 | `cd backend && npx jest src/__tests__/gitWebhookProviders.test.js src/__tests__/gitWebhooks.test.js` |
| FR3 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | duplicate delivery no second row/write; `failed` row reprocesses; error 500 | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR4 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | other repository/project ignored; two providers cannot cross-match; ambiguous branch ignored; URL/branch match applies | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR5 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | `pr_state` open/draft/close/merge mapping; status/phase/review_state unchanged; separate from the changes-requested handoff | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR6 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | changes-requested calls `FixDispatchService`/`FixRequestService` under manual/auto; `off` no request; approval/comment no request; handoff makes no provider call; status/phase/review_state change only here | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR7 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | merge/close/changes-requested create one project-audience `git_review` notification with no secret/payload | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR8 | Backend/migration | `backend/src/__tests__/gitWebhookMigrations.test.js`, `gitWebhooks.test.js` | delivery fields/outcomes; no raw-body column; unique `(repo_id, delivery_id)`; duplicate adds no row | `cd backend && npx jest src/__tests__/gitWebhookMigrations.test.js src/__tests__/gitWebhooks.test.js` |
| NFR1 | Backend route | `backend/src/__tests__/gitWebhooks.test.js` | 1 MiB+ body 413 before parse; bad signature never parses/applies; constant-time helper used; malformed JSON only after verification | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR2 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | older non-terminal ignored; newer terminal merge/close wins; duplicate id idempotent; body-hash fallback | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR3 | Backend unit | `backend/src/__tests__/gitWebhooks.test.js` | no provider fetch on either path; missing/undecryptable secret 401; DB failure 500 without partial writes | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR4 | Backend unit | `backend/src/__tests__/gitWebhooks.test.js`, `gitWebhookProviders.test.js` | secret/signature/raw body absent from logs, errors, notifications and rows | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/gitWebhookProviders.test.js` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhookMigrations.test.js src/__tests__/gitWebhookProviders.test.js src/__tests__/gitWebhooks.test.js
cd backend && npm test
cd backend && npm run lint
cd backend && npm run test:integration
```

Phase A runs the migration/service tests; B1 adds provider tests; B2 adds route
and raw-body tests; C adds handoff/notification/Forgejo smoke. The full backend
suite runs at the end of every phase.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | reviewer | 1. 00 duplicated FR/NFR, assumptions and change impact, diverging from 01. 2. Status/phase “never changes” contradicted the FR6 fix transition. 3. NFR3 said no provider I/O while `createOrEnsure` resolves the PR head over HTTP. 4. Secret/receiver routes had no provider discriminator for multiple connected providers. 5. The 068 rollback could not restore the old notification check with `git_review` rows. 6. Phase B exceeded the 8-file lane cap. 7. Draft PRs mapped to `open`. 8. The plan referenced a nonexistent `gitConnections.test.js`. 9. The review record was pending. | 1. Requirements/assumptions/change impact moved to `01`; `00` links. 2. FR5 scoped to `pr_state`; FR6 documents the fg-32 transition. 3. Handoff passes a precomputed `branchResolution` to `createOrEnsureWithClient`; no provider call, with a test. 4. `:provider` added to secret/read/receiver routes and two-provider tests. 5. Non-destructive rollback keeps the extended check and rows; rollback test inserts a `git_review` row. 6. Phase B split into B1 (5 files) and B2 (8 files). 7. Draft flags mapped for all providers with draft fixtures. 8. Nonexistent path removed; env docs added. 9. This record. | requested |

Non-blocking review items are addressed in `01`/`02`: malformed-body behaviour
is one rule (400 + `failed`, no ticket), conflict classification is explicit,
the handoff passes the event SHA or cached SHA, Forgejo review events are scoped
with a D9 smoke and polling fallback, env files are in B2, the connect-permission
audit is corrected, and the delivery-id fallback is documented.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | pending |
