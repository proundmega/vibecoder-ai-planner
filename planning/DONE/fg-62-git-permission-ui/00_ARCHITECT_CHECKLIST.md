---
id: "fg-62"
title: "Permission-Aware Git Settings"
status: done
priority: "P2"
effort: "Small"
scope: "Frontend"
created: "2026-11-29"
updated: "2026-11-29"
pr: 294
branch: "feat/fg-62-git-permission-ui"
depends_on: ["fg-57"]
---

# 00 — Permission-Aware Git Settings (fg-62)

> Lightweight suite: a small, single-layer change with no API/DB contract,
> auth/permission, migration, or agent-boundary change. Use the full templates
> when any of those apply.

## Why this ticket exists

The project Git page always fetches repository status and renders
connect/disconnect/branch/review controls. The backend reads require the project
owner or a super admin, so other members see a generic load failure, and
`PROJECT_MANAGE_MEMBERS` alone does not grant those reads. This ticket checks
project ownership before fetching and shows an explicit read-only notice.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Load project access before Git data and render controls for the owner or a super admin. | The owner (even with no role permissions) and a super admin see connections, branches and reviews; the project fetch runs before the Git calls. |
| FR2 | Non-owner/non-super-admin users get a permission notice and no Git requests or controls. | A member sees “Only the project owner or a super admin…”, and no `/git` repos/branches/reviews call or connect/disconnect/branch/review button is rendered. |
| NFR1 | `PROJECT_MANAGE_MEMBERS` alone does not expose Git reads. | A project admin who is not the owner still sees the notice and no controls; backend reads remain owner/super-admin only. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The project API is readable by project members and returns `ownerId`. | Access cannot be derived; the page falls back to the notice. | View test with a member project fetch. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, backend, agent, permissions model | n/a — view gating only; backend rules unchanged | readiness gate |
| Rollback | revert the change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood
- [x] Every requirement above has a testable acceptance statement
- [x] Assumptions are listed (or explicitly none) with a validation path
- [x] The verification command/test is identified
- [x] No API, database, auth, migration or agent-boundary change is involved

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #294, merged `a167895` | ☑ |
| Implementation completed | `099908e` (PR #294, merged `a167895`) | ☑ |
| Verification results | `03` Results (frontend 71/626, backend 175/2206, contract 39) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Align backend Git reads/connect permissions for non-owner project admins | self | Security | separate ticket if the policy changes | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Non-owner project admins | allow Git reads / keep owner+super-admin | Keep the backend rule; show the notice | Answered 2026-11-29: keep owner+super-admin reads |
