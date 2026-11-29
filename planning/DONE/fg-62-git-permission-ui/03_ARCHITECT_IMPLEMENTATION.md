# 03 — Implementation (fg-62)

> Lightweight suite: use with the lightweight `00`; requirements live there.

## Plan

1. **Project access gate** — fetch the project, derive owner/super-admin access
   and skip Git calls otherwise — verify: `gitConnections.test.ts`.
2. **Control gating** — hide connect/disconnect/branch/review controls for
   users without access and show an explicit notice — verify:
   `gitConnections.test.ts`.
3. **Evidence** — record the result and close fg-57 D20 on merge — verify:
   `planning/check-planning.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `frontend/src/views/GitConnections.vue` | MODIFY | Fetch the project, gate Git data and controls by owner/super-admin access. |
| `frontend/src/__tests__/gitConnections.test.ts` | MODIFY | Set an authenticated user, return project access and cover owner/member/project-admin views. |
| `planning/fg-62-git-permission-ui/00_ARCHITECT_CHECKLIST.md` | CREATE | Requirements and status. |
| `planning/fg-62-git-permission-ui/03_ARCHITECT_IMPLEMENTATION.md` | CREATE | Plan, matrix and result. |
| `planning/DONE/fg-57-git-provider-abstraction/00_ARCHITECT_CHECKLIST.md` | MODIFY | Point D20 at this follow-up. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Frontend unit | `frontend/src/__tests__/gitConnections.test.ts` | owner/super admin sees the controls after the project fetch | `cd frontend && npx vitest run src/__tests__/gitConnections.test.ts` |
| FR2 | Frontend unit | `frontend/src/__tests__/gitConnections.test.ts` | non-owner member sees the notice and no Git calls/controls | `cd frontend && npx vitest run src/__tests__/gitConnections.test.ts` |
| NFR1 | Frontend unit | `frontend/src/__tests__/gitConnections.test.ts` | `PROJECT_MANAGE_MEMBERS` alone does not expose reads | `cd frontend && npx vitest run src/__tests__/gitConnections.test.ts` |

Name tests with the requirement ID (`FR1`) so `fg-51` can map the evidence.

## Verification commands

```bash
node planning/check-planning.js
cd frontend && npx vitest run src/__tests__/gitConnections.test.ts
cd frontend && npm test -- --run
cd frontend && npm run typecheck
cd frontend && npm run lint
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | Blocking: Plan merged was checked while the PR was in review; the non-owner super-admin path had no regression test. | Set Plan merged to pending; added a non-owner super-admin test and a project-access failure test. | passed; merged as `a167895` (#294) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-11-29 | `099908e` (PR #294) | Frontend 71 files / 626 tests; backend 175 suites / 2206 tests; contract 39 | FR1/FR2/NFR1 pass: owner and super admin see controls; member and non-owner project admin see the notice with no Git reads or controls |
