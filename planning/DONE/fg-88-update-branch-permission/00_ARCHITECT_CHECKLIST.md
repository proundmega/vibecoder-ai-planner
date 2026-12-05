---
id: "fg-88"
title: "Verify Branch-Update Permission Boundary"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-04"
updated: "2026-12-04"
pr: 397
branch: "feat/fg-88-update-branch-permission"
depends_on: ["fg-36"]
---

# 00 — Verify Branch-Update Permission Boundary (fg-88)

> Light suite: a test-only verification of an existing security boundary.

## Why this ticket exists

`fg-36` D7 requires the human “Update branch” action to be owner/super-admin
only. The controller already calls `requireProjectAccess(..., owner/super
admin)` (`gitRoutes.test.js` covers the owner and the rejected non-owner), but
the super-admin allowance had no explicit regression test. This ticket verifies
the whole boundary and closes D7 without changing production code.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A human can update a review branch only as the project owner or a super admin. | Route tests: owner → 200 and `BranchUpdateService.update` called; super admin on a project they do not own → 200 and the service called; non-owner `project_admin` → 403 and the service not called. |
| NFR1 | The granted-node path and request validation are unchanged. | A granted pool node still updates the branch; a malformed `expectedHeadSha` still returns 400 before the service is called. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `requireProjectAccess` is the single human gate for this route. | A member could update a branch through another path. | Route middleware + controller reviewed; the 403/200 tests exercise it. |
| A2 | A non-owner `project_admin` is a representative denied human. | A lower role might pass where this test does not. | The owner check runs before role permissions; the test mocks a valid bearer. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Production code | none — verification only | `gitRoutes.test.js` |
| API/DB/auth/agent | none | readiness gate |
| Tests | add the super-admin allowance case | `gitRoutes.test.js` |
| Rollback | revert the test/doc change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #397, merged `642e075a` | ☑ |
| Implementation completed | `967da3ef`; bookkeeping `30235ec3`; reviewed `88c6047e`; final head `aa4d42ef` | ☑ |
| Verification results | `03` Results (backend 2824; git routes 80; lint 0 errors) | ☑ |
| Suite closed | #397, merged `642e075a`; `fg-36` D7 closed; D1 remains deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Hide or disable the update-branch action for non-owners in the UI if it is currently visible | self | UX | follow-up | open |

## Decisions needed from the user

*None. The server boundary is the security control; the UI affordance is a
separate follow-up.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
