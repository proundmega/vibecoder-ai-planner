---
id: "fg-61"
title: "Forgejo/Gitea File Content"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
created: "2026-11-29"
updated: "2026-11-29"
pr: 290
branch: "feat/fg-61-forgejo-file-content"
depends_on: ["fg-57"]
---

# 00 — Forgejo/Gitea File Content (fg-61)

> Lightweight suite: a small, single-layer change with no API/DB contract,
> auth/permission, migration, or agent-boundary change. Use the full templates
> when any of those apply.

## Why this ticket exists

`fg-57` left `ForgejoGitProvider.getFileContent()` returning `null`, so
repository-profile detection cannot read files on Forgejo/Gitea while GitHub and
GitLab support it. This ticket reads a file through the Forgejo/Gitea contents
API and decodes its base64 response.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Read a file from Forgejo/Gitea at an explicit or default ref. | A base64 file response is decoded to text; the request uses `contents/<path>?ref=<ref>` and defaults to the repo default branch. |
| FR2 | Missing files, directories and invalid paths fail safely. | A 404 returns `null`, a directory response returns `null`, and an absolute/`..` path is rejected before the request. |
| NFR1 | Path encoding is segment-safe. | Each path segment is URL-encoded and slash-separated; traversal segments are rejected. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Forgejo/Gitea return base64 file content with `encoding: "base64"`. | Decoding would return garbage; a non-base64 string is returned unchanged. | Unit test with the documented payload. |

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
| Plan merged | #290, merged `5ba4515` | ☑ |
| Implementation completed | `602b625` (PR #290, merged `5ba4515`) | ☑ |
| Verification results | `03` Results (backend 175/2206, frontend 71/621, contract 39) | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Binary/large-file handling and a size cap for profile reads | self | Reliability | only if profiles need non-text files | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Missing ref default | provider default / `main` | Repo default branch, then `main` | Answered 2026-11-29: repo default branch, then `main` |
