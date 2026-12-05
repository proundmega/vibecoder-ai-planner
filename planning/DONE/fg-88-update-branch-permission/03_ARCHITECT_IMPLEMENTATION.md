# 03 — Implementation (fg-88)

> Light suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Add the missing super-admin case** — route test with a non-owned project
   and a `super_admin` bearer — verify: `gitRoutes.test.js`.
2. **Verify the boundary** — owner, non-owner and granted-node tests — verify:
   same file.
3. **Close fg-36 D7** — register and index updates — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `backend/src/__tests__/gitRoutes.test.js` | MODIFY | `FR1 lets a super admin update a review branch they do not own`. |
| `planning/fg-88-update-branch-permission/*` | CREATE | This suite (moved to `DONE/` on closeout). |
| `planning/DONE/fg-36-merge-lifecycle/00_ARCHITECT_CHECKLIST.md` | MODIFY | D7 points at fg-88. |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index the suite. |

No production code changes.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend route | `backend/src/__tests__/gitRoutes.test.js` | `updates a review branch for the owner with a pinned head`; `FR1 lets a super admin update a review branch they do not own`; `rejects a non-owner branch update` | `cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand` |
| NFR1 | Backend route | `gitRoutes.test.js` | `lets a granted pool node update a review branch`; `rejects a malformed expected head SHA` | same |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npx jest src/__tests__/gitRoutes.test.js --runInBand
cd backend && npm test
cd backend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None. Self-check of the owner/super-admin route cases. | — | — |
| 1 | independent reviewer | Bookkeeping only: PENDING said In progress while `00`/roadmap said In review; the review record was a placeholder. Content otherwise verified. | Committed the PENDING In review row and added this round. `fg-36` D7 stays `scheduled` until merge. | passed at `88c6047e`; bookkeeping in `30235ec3` |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-04 | `967da3ef` | Backend 2824; git routes 80; lint 0 errors | FR1/NFR1 pass: the owner and a super admin on a non-owned project update a review branch; a non-owner `project_admin` gets 403 and the service is not called; a granted pool node still succeeds and a malformed SHA still returns 400. No production change. |
| 2026-12-04 | merged `642e075a` | Jenkins PR-397 #4 and #5 SUCCESS (final head `aa4d42ef`); backend 2824; git routes 80 | Merged as #397; closes `fg-36` D7. fg-88 D1 (hide/disable the update-branch UI for non-owners if visible) remains deferred. |
