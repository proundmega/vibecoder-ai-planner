---
id: "fg-85"
title: "Poll the Asynchronous Branch-Update Result"
status: done
priority: "P2"
effort: "Small"
scope: "Backend"
template: light
risk: "low"
created: "2026-12-03"
updated: "2026-12-03"
pr: 391
branch: "feat/fg-85-branch-update-poll"
depends_on: ["fg-36"]
---

# 00 — Poll the Asynchronous Branch-Update Result (fg-85)

> Light suite: a single backend service change with no API/DB/auth/agent change.

## Why this ticket exists

GitHub computes mergeability asynchronously after an “Update branch” call. The
backend re-reads once and, if the state is unchanged, returns `retryable: true`
(`fg-36` D6). The caller then has to retry the whole request, and a branch that
already updated is often reported as unchanged. This ticket polls the re-read a
bounded number of times with a short delay before falling back to the existing
retryable result.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | After a successful update, re-read mergeability up to `MERGE_UPDATE_POLL_ATTEMPTS` times, waiting `MERGE_UPDATE_POLL_SECONDS` between reads, and stop as soon as the state or head changes. | Unit: `behind` → `behind` → `clean` with the default 3 attempts sleeps twice and returns `clean`/`retryable: false`/`polls: 2`; a head change after one poll resolves with `polls: 1`. |
| FR2 | Exhausting the bounded polls keeps the existing retryable behavior, and a failed re-read stops polling without turning the successful update into an error. | Unit: three unchanged reads return `retryable: true`/`polls: 2`; a rejected poll returns `updated: true`, `retryable: true`, `pollError` and no throw. |
| NFR1 | The poll is bounded and configurable: 1–10 attempts, 1–10 seconds; one attempt performs no sleep. | Unit: clamp tests for both env vars; `MERGE_UPDATE_POLL_ATTEMPTS=1` performs no polls and never sleeps. |
| NFR2 | No DB, auth or agent change; the update-branch response only gains additive `polls`/`pollError` fields (OpenAPI/client updated); conflict/unsupported/provider-error behavior is unchanged. | The spec/client are regenerated; the existing `branchUpdateService` and `gitRoutes` suites pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | A head change or a state change is a reliable completion signal; if a provider omits `headSha`, the state change is the only signal and the poll stays bounded. | Polling could stop too early or too late. | Unit tests for both signals; an exhausted poll stays retryable. |
| A2 | Two extra reads (4s at defaults) are acceptable for this route. | A slow update path; operators can lower the attempts/seconds. | Clamp tests; defaults documented in `.env.example`. |
| A3 | A poll failure should not fail an update that already succeeded. | The caller would think the update failed. | Unit test keeps `updated: true` with `pollError`. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| Branch update service | Bounded polling after the provider update | `BranchUpdateService.js` |
| API | additive `polls`/`pollError` on the update-branch 200; spec/client regenerated | `api/git.js`, generated client |
| DB/auth/agent | none | readiness gate |
| Config | `MERGE_UPDATE_POLL_ATTEMPTS`, `MERGE_UPDATE_POLL_SECONDS` | `.env.example`, Compose |
| Rollback | revert the service/config change | git revert |

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database, auth, migration or agent-boundary change is involved; the
      response only gains optional fields.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #391, merged `6f5cb4ad` | ☑ |
| Implementation completed | `f738bf9d`; review fix `bef3f666` | ☑ |
| Verification results | `03` Results (backend 2817; branch/route 98; lint 0 errors) | ☑ |
| Suite closed | #391, merged `6f5cb4ad`; `fg-36` D6 closed; D1–D2 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Provider capability flag for asynchronous branch updates instead of polling every provider | self | Reliability | follow-up | open |
| D2 | Push-based branch-update completion (webhook) instead of bounded polling | self | Operations | follow-up | open |

## Decisions needed from the user

*None. The 3 × 2s default is conservative and configurable; one attempt
disables the extra polls.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
