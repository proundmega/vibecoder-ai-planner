# 03 — Implementation (fg-111)

> **Light suite:** use with the lightweight `00`; requirements live there.

## Plan

1. **One classifier** — add `isRetryableStatus(status, text)` for 408/425/429,
   5xx and GitHub rate-limit 403 — verify: table test.
2. **GitHub** — replace the four inline status checks, preserving the existing
   `status == null` behavior — verify: merge 408/403 tests.
3. **GitLab** — replace the merge/revert/checks checks — verify: merge 408 test.
4. **Link the deferred item** — point `fg-82` D1 here and index the suite.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/providers/retryable.js` | CREATE | Shared retryable-status helper. |
| `backend/src/providers/github/index.js` | MODIFY | Update/merge/revert/checks classifiers use the helper. |
| `backend/src/providers/git/gitlab.js` | MODIFY | Merge/revert/checks classifiers use the helper. |
| `backend/src/__tests__/providerRetryable.test.js` | CREATE | Accepted/rejected status table. |
| `backend/src/__tests__/githubMergeChecks.test.js` | MODIFY | 408, 403 rate-limit and 403 permission cases. |
| `backend/src/__tests__/gitProviders.test.js` | MODIFY | GitLab 408 merge case. |
| `planning/DONE/fg-82-merge-queue-retry/00_ARCHITECT_CHECKLIST.md` | MODIFY | D1 points at fg-111. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite as `In review (#449)`. |
| `planning/fg-111-retryable-provider-failures/*` | CREATE | This suite. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `providerRetryable.test.js` | accepted/rejected status table incl. the 403 split | `cd backend && npx jest src/__tests__/providerRetryable.test.js --runInBand` |
| FR2 | Backend unit | `githubMergeChecks.test.js` | merge 408, 403 rate limit, 403 permission | `cd backend && npx jest src/__tests__/githubMergeChecks.test.js --runInBand` |
| FR3 | Backend unit | `gitProviders.test.js` | GitLab merge 408 | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |
| NFR1 | Backend unit | existing provider/queue suites | conflict, 5xx, cap and non-retryable paths unchanged | `cd backend && npm test` |

Name tests with the requirement ID (`FG-111 FR1`) so evidence can be mapped.
Run `node planning/check-planning.js` and `node planning/check-templates.js`.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the 403 discriminator and the preserved `status == null` paths. | — | — |
| 1 | independent reviewer | Non-blocking: the GitLab checks classifier omitted the response text so a text-only 403 rate limit stayed terminal; `classifyChecksError` returned already-classified errors without a test confirming they keep `details.retryable`; D3 was marked open even though the conflict classifiers already handle the 409. | Passed the GitLab response text into both checks paths, documented and tested the already-classified early return, and marked D3 done. | approved; merged as #449 |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `91475bfc` | Backend 203 suites / 2888 tests; targeted 120/120; lint 0 errors | Adds the shared retryable-status helper and applies it to GitHub/GitLab; 408/425/429/5xx and GitHub rate-limit 403 retry, while permission 403/4xx/conflict stay terminal. |
| 2026-12-06 | `6a8e38cc` | Merged master 203 suites / 2888 tests (closeout head: 203/2890; targeted 122/122); lint 0 errors | Merged as #449; closes fg-82 D1. The closeout passes the GitLab checks text, confirms an already-classified checks error keeps its retryable details, and marks D3 done. |
