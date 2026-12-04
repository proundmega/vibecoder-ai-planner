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
| `planning/fg-88-update-branch-permission/*` | CREATE | This suite. |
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
| 0 | primary | pending | pending | pending |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| pending | pending | pending | pending |
