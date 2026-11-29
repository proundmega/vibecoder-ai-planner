# 03 — Implementation (fg-63)

> Requirements live in `01_ARCHITECT_REQUIREMENT.md`; the design and failure
> analysis live in `02_ARCHITECT_DESIGN.md`; status and deferred scope live in
> `00_ARCHITECT_CHECKLIST.md`.

## Work order

The feature is split into three lanes so each stays within the repo's
8-file/400-line review budget. Phase A can merge without exposing the receiver;
phase B adds the receiver; phase C adds the fix handoff and notifications.

| Phase | Scope | Exit |
|---|---|---|
| A | Migration 068, secret storage, rotate/read routes, controller/service helpers | Owner can rotate and read webhook metadata; no receiver yet |
| B | Provider verification/normalization, raw-body mount, receiver route, delivery service, PR-state sync | Signed fixtures apply `pr_state`; unsigned/other-repo requests do nothing |
| C | Changes-requested fix handoff, notification type/service, retry/ordering edge cases | Human verdict starts a fix only under the policy; merge/close notify |

Phase B may ship with `changes_requested` recorded but no fix request if phase C
is split; FR6 stays open until phase C lands.

## Per-file changes

| File | Action | Phase | Change |
|---|---|---|---|
| `backend/src/migrations/068_git_webhooks.sql` | CREATE | A | Secret columns, delivery table, notification type check |
| `backend/src/migrations/068_git_webhooks_rollback.sql` | CREATE | A | Drop the table/columns; restore the notification check |
| `backend/src/migrations/apply.js` | MODIFY | A | Register 068 |
| `backend/src/services/GitProjectService.js` | MODIFY | A | `rotateWebhookSecret`, `getWebhookInfo`, URL derivation |
| `backend/src/controllers/gitController.js` | MODIFY | A/B | Secret/read handlers and receiver handler |
| `backend/src/api/git.js` | MODIFY | A/B | Owner routes plus the public receiver route |
| `backend/src/index.js` | MODIFY | B | `express.raw` mount for `/api/v1/git/webhooks` before `express.json` |
| `backend/src/providers/git/GitProvider.js` | MODIFY | B | Document/validate the optional webhook methods and capability flag |
| `backend/src/providers/git/github.js` | MODIFY | B | `verifyWebhook`, `normalizeWebhookEvent` |
| `backend/src/providers/git/forgejo.js` | MODIFY | B | `verifyWebhook`, `normalizeWebhookEvent` |
| `backend/src/providers/git/gitlab.js` | MODIFY | B | `verifyWebhook`, `normalizeWebhookEvent` |
| `backend/src/services/GitWebhookService.js` | CREATE | B/C | Resolve/verify/dedupe/match/apply/handoff |
| `backend/src/services/NotificationService.js` | MODIFY | C | `git_review` type and `createForGitEvent` |
| `backend/src/__tests__/gitWebhooks.test.js` | CREATE | B/C | Service + route coverage |
| `backend/src/__tests__/gitWebhookProviders.test.js` | CREATE | B | Fixtures/signature/normalization per provider |
| `backend/src/__tests__/gitWebhookMigrations.test.js` | CREATE | A | Migration/rollback assertions |
| `backend/src/__tests__/gitConnections.test.js` | MODIFY | A | Secret route permission coverage if the view is extended (D2 may defer) |

Exact test names carry the requirement id (`FR1`, `NFR1`, …) so fg-51 can map
evidence.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit/route | `backend/src/__tests__/gitWebhooks.test.js` | owner rotates and reads metadata; member/project admin refused; secret absent from GET | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR2 | Backend unit/route | `backend/src/__tests__/gitWebhookProviders.test.js`, `gitWebhooks.test.js` | valid GitHub/Forgejo/GitLab signatures pass; missing/wrong signature 401; unsupported provider/local 401 | `cd backend && npx jest src/__tests__/gitWebhookProviders.test.js src/__tests__/gitWebhooks.test.js` |
| FR3 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | duplicate delivery no second write; failed row reprocesses; error returns 500 | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR4 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | other repository/project ignored; ambiguous branch ignored; matching URL/branch applies | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR5 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | open/draft/close/merge map to `pr_state`; status/phase/review_state unchanged | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR6 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | changes-requested calls `FixDispatchService`/`FixRequestService` under manual/auto; `off` makes no request; approval/comment never does | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR7 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | merge/close/changes-requested create one project-audience `git_review` notification with no secret/payload | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| FR8 | Backend/migration | `backend/src/__tests__/gitWebhookMigrations.test.js`, `gitWebhooks.test.js` | delivery row fields/outcomes; no raw body column; unique `(repo_id, delivery_id)` | `cd backend && npx jest src/__tests__/gitWebhookMigrations.test.js src/__tests__/gitWebhooks.test.js` |
| NFR1 | Backend route | `backend/src/__tests__/gitWebhooks.test.js` | 1 MiB+ body 413 before parse; bad signature never parses/applies; constant-time helper used | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR2 | Backend service | `backend/src/__tests__/gitWebhooks.test.js` | older event ignored; terminal newer merge wins; duplicate id idempotent | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR3 | Backend unit | `backend/src/__tests__/gitWebhooks.test.js` | no provider fetch; missing/undecryptable secret 401; DB failure 500 without partial writes | `cd backend && npx jest src/__tests__/gitWebhooks.test.js` |
| NFR4 | Backend unit | `backend/src/__tests__/gitWebhooks.test.js`, `gitWebhookProviders.test.js` | secret/signature/raw body absent from logs, errors, notifications and rows | `cd backend && npx jest src/__tests__/gitWebhooks.test.js src/__tests__/gitWebhookProviders.test.js` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitWebhookMigrations.test.js src/__tests__/gitWebhookProviders.test.js src/__tests__/gitWebhooks.test.js
cd backend && npm test
cd backend && npm run lint
cd backend && npm run test:integration
node planning/check-planning.js
```

When phase A lands without the receiver, run the migration/service tests; when
phase B lands, add the route/service tests; when phase C lands, add the handoff
and notification tests. The full backend suite is run at the end of every phase.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | pending | pending | pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | pending |
