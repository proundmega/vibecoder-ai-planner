# 03 — Implementation (fg-105)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **Resolve the interval** — read, clamp and default the env value; use it when
   `intervalMs` is omitted — verify: env and service tests.
2. **Count the work** — add the counter and record each successful pass —
   verify: service test with an injected recorder.
3. **Document it** — env comment and README row — verify: file review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/utils/envValidation.js` | MODIFY | `GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS` `60–604800`, default `86400`. |
| `backend/src/services/GitProjectService.js` | MODIFY | Env interval resolver and injected metric recorder. |
| `backend/src/services/GitWebhookSecretMetrics.js` | CREATE | Cleared-rows counter. |
| `backend/src/__tests__/envValidation.test.js` | MODIFY | Default/boundary/out-of-range cases. |
| `backend/src/__tests__/gitWebhooks.test.js` | MODIFY | Configured-interval and metric cases. |
| `.env.example`, `README.md` | MODIFY | Interval documented and listed as enforced. |
| `planning/DONE/fg-78-webhook-secret-cleanup/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-105. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#433)`. |
| `planning/fg-105-secret-cleanup-interval/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `envValidation.test.js`, `gitWebhooks.test.js` | default/bounds and configured-interval scheduling | `cd backend && npx jest src/__tests__/envValidation.test.js src/__tests__/gitWebhooks.test.js --runInBand` |
| FR2 | Backend unit | `gitWebhooks.test.js` | recorder gets the cleared count; failures do not record | same |
| NFR1 | Backend unit | `gitWebhooks.test.js` | explicit override, immediate pass, failure and stop | same |

Name tests with the requirement ID (`FG-105 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the default, boundaries, configured interval and failure path. | — | — |
| 1 | independent reviewer | Non-blocking: the `start` comment still said "then daily"; the failure path did not assert that no metric is recorded; the closeout was still needed. | Fixed the comment, added the failure assertion to the existing test, and this closeout flips fg-78 D1 and records the merge. | approved; merged as #433 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `b9f56f8c` | Backend 201 suites / 2859 tests; env validation 36/36; lint 0 errors | The loop schedules from the bounded env interval when no override is passed and increments the cleared-rows counter only for positive passes; the immediate pass, daily default, failure logging and stop behavior are unchanged. |
| 2026-12-06 | `f668095b` | Merged master 201 suites / 2859 tests (PR head `a854d0ce`: 201/2859); env 36/36; lint 0 errors | Merged as #433; closes fg-78 D1. |
