---
id: "fg-60"
title: "Git Provider Pagination"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
created: "2026-11-29"
updated: "2026-11-29"
pr: 287
branch: "feat/fg-60-git-pagination"
depends_on: ["fg-57"]
---

# 00 — Git Provider Pagination (fg-60)

> Lightweight suite: a small, single-layer change with no API/DB contract,
> auth/permission, migration, or agent-boundary change. Use the full templates
> when any of those apply.

## Why this ticket exists

`fg-57` closed the provider abstraction, but the Forgejo/Gitea and GitLab
listings still stop after the first page (50 and 100 items). A repository with
more branches or open reviews hides entries, and an idempotent publish can miss
an existing review and attempt a duplicate. This ticket pages through the
provider listings with a bounded page count.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Forgejo/Gitea branch and review listings read every page, and duplicate-review detection searches every page. | A second page containing the only vibecode branch/review is returned; an open PR on page 2 is reused instead of creating a duplicate. |
| FR2 | GitLab branch and review listings read every page. | A second page containing the only vibecode branch/review is returned. |
| NFR1 | Paging is bounded and deterministic. | The page loop stops at the configured cap and never loops forever if the provider ignores `page`. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Forgejo/Gitea accept `limit`/`page` and GitLab accepts `per_page`/`page`. | Listings stop or repeat; the cap still bounds work. | Provider unit tests with two-page responses. |
| A2 | More than one page is rare, so a small cap is acceptable. | Very large repositories may truncate; the cap is explicit. | `MAX_PAGES` constant and tests. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API, DB, frontend, agent, permissions, jobs | n/a — provider internals only | readiness gate |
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
| Plan merged | this suite | ☑ |
| Implementation completed | `f40feae` (PR #287, merged `080eb34`) | ☑ |
| Verification results | `03` Results (backend 174/2187, frontend 71/621, contract 39) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Link-header pagination and a per-provider page-size knob | self | Reliability | only if large repositories need it | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Page cap | 20 / 50 / configurable | 50 (2,500 Forgejo / 5,000 GitLab items) | Answered 2026-11-29: 50 pages; a configurable knob stays in D1 |
