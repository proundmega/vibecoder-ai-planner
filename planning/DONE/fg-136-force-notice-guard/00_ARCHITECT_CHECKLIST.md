---
id: "fg-136"
title: "Force Notice Guard Across Project Reloads"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 520
branch: "feat/fg-136-force-notice-guard"
depends_on: ["fg-135"]
---

# 00 — Force Notice Guard Across Project Reloads (fg-136)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-135 guarded the force result with `props.projectId !== projectId`, but the
handler then awaits `Promise.all([load(), loadForced()])` and writes the
notice/error **after** that second await. A project switch during those reloads
therefore still paints project A's "#42 was forced" notice over project B's
rows. The reviewer reproduced it with a temporary test and recorded fg-135 D3.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | The force handler re-checks `disposed` and `props.projectId` after its post-result reloads, so a switch during them cannot write the notice, warning or error on the new project. | A component test switches projects while the force's reload is pending, resolves it, and asserts no notice/error and only the new project's rows. |
| NFR1 | Frontend-only; the single-project force path is unchanged and no API/backend/generated-client change is involved. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The reloads are the last await before the result writes, so one extra guard covers notice, warning and error. | A later write would still leak. | The handler has no further `await` after the guard. |
| A2 | A switch during the reloads also bumps the load sequence tokens, so the reload results themselves are already stale. | Project A's rows could land on B. | The test asserts only B's rows after both reads settle. |

## Change impact

Adds one early return in `MergeQueuePanel.force()` after the reloads. No
production behavior change when the project does not change.

Failure modes and security:

- Cross-project notice/error leakage is removed; the sequence tokens already
  keep the rows correct.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or API-contract change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #520; feature `7de529ae`; merge head `de717bea` (on top of #516/#519 docs) | ☑ |
| Verification results | `03` → Results (frontend 748/75; targeted 35; backend 3056; typecheck; lint 0 errors); Jenkins PR-520 #4 (`f24a955c`) SUCCESS; merged as `de717bea`; merged-tree planning 0 warnings | ☑ |
| Merge | #520 merged `de717bea`; fg-135 D3 closed; fg-136 D1 remains deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Cancel the force request itself when the project changes instead of ignoring its result | self | Robustness | follow-up; the request has no abort signal and the backend work is already done | open |

## Decisions needed from the user

*None; a single guard closes the last cross-project write.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
