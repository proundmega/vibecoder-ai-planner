# 03 — Implementation (fg-60)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Forgejo/Gitea paging** — add a bounded page loop to `listBranches`,
   `listReviewRequests` and `_findReview` — verify: `gitProviders.test.js`.
2. **GitLab paging** — add the same bounded loop to `listBranches` and
   `listReviewRequests` — verify: `gitProviders.test.js`.
3. **Result evidence** — update the `fg-57` D15 row and record the result —
   verify: `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/providers/git/forgejo.js` | MODIFY | Page branch/review listings and existing-review detection; cap the loop. |
| `backend/src/providers/git/gitlab.js` | MODIFY | Page branch/review listings; cap the loop. |
| `backend/src/__tests__/gitProviders.test.js` | MODIFY | Two-page branch/review tests and a page-2 duplicate-review test. |
| `planning/fg-60-git-provider-pagination/00_ARCHITECT_CHECKLIST.md` | CREATE | This suite's requirements and status. |
| `planning/fg-60-git-provider-pagination/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and result. |
| `planning/DONE/fg-57-git-provider-abstraction/00_ARCHITECT_CHECKLIST.md` | MODIFY | Point D15 at this follow-up. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | Forgejo/Gitea reads page 2 and reuses a page-2 review | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |
| FR2 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | GitLab reads page 2 for branches and reviews | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |
| NFR1 | Backend unit | `backend/src/__tests__/gitProviders.test.js` | The page loop stops at the cap | `cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitProviders.test.js --runInBand
cd backend && npm test
cd frontend && npm test -- --run
cd frontend && npx vitest run src/__tests__/api-contract.test.ts
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | Blocking: `Plan merged` was checked while the PR was still `in_review`. Non-blocking: qualify the page-2 reuse as Forgejo-only and add GitLab/review cap coverage. | `Plan merged` became true when #287 merged as `080eb34`; no code change. Added the cap tests (`f975c6c`) and qualified the PR/`03` wording (`b570b7e`). | passed; merged as `080eb34` (#287) |
| 1 | closeout reviewer | Review record was blank while the suite was done. | Recorded round 0, including the Plan-merged finding and its #287 merge resolution. | this PR (#289) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-11-29 | `f40feae` (PR #287) | Backend 174 suites / 2187 tests; frontend 71 files / 621 tests; contract 39 | FR1/FR2/NFR1 pass: two-page branch/review listings, Forgejo page-2 duplicate review reuse, and 50-page cap coverage for both providers and both listing paths |
