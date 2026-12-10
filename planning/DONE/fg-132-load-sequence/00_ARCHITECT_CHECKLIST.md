---
id: "fg-132"
title: "Merge Queue Stale List Response Guard"
status: done
priority: "P3"
effort: "Small"
scope: "Frontend"
template: light
risk: "low"
created: "2026-12-10"
updated: "2026-12-10"
pr: 506
branch: "feat/fg-132-load-sequence"
depends_on: ["fg-131"]
---

# 00 — Merge Queue Stale List Response Guard (fg-132)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-131's revert assumed the status selection could not change during a read,
because the select and Refresh are disabled while `loading`. The reviewer
corrected that: they are enabled during an **in-flight force**, and `force()`
calls `load()` again after the force result. A filter change and the force's
post-result read can therefore overlap, and an older response that resolves last
overwrites the newer rows (or paints a stale error). This slice adds a request
sequence token so only the latest read may write the panel.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Only the newest in-flight list read may write `entries`, `appliedFilter`, `error` or `loading`; a superseded read that resolves or rejects later is ignored. | Component tests resolve/reject an older read after a newer one and assert the newer rows, filter and error banner are unchanged. |
| FR2 | A superseded read must not clear the `loading` flag of the newer read. | The overlap test asserts `loading` stays true until the newest read settles. |
| NFR1 | Frontend-only; the single-read path, the filter revert and the force flow are unchanged, and no API/backend/generated-client change is involved. | No backend diff; typecheck, lint and the frontend suite pass. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The sequence token is a plain closure counter; unmount needs no reset. A late list read can still write dead refs, which is harmless (no timers or DOM); the force path keeps its `disposed` guard. | A stale write on a dead instance. | The token check runs before any panel write; late writes have no timers or DOM effect. |
| A2 | `force()` may call a superseded `load()`; its notice/warning still describe the force and stay valid. | A missing force message. | The overlap test asserts the force notice is still shown. |
| A3 | Refresh/select remain disabled while `loading`, so the only realistic overlap is a force plus a filter change. | An untested path. | The overlap test models exactly that path. |

## Change impact

Adds a `loadSeq` counter in `MergeQueuePanel.vue`; every completion checks it
before writing panel state, and the `loading` reset is guarded too. No
production behavior change for a single read.

Failure modes and security:

- Out-of-order responses can no longer replace newer rows or show a stale error.
- The backend is untouched; this is a display-consistency fix only.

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
| Plan + implementation | PR #506; feature `232f3e07`; merge head `2f28df0d` (on top of fg-51 `fda5c052`) | ☑ |
| Verification results | `03` → Results (frontend 730/74; targeted 24; backend 3025 on the PR base; typecheck; lint 0 errors); Jenkins PR-506 #3 (`7325eec9`) SUCCESS; merged-tree rerun backend 3049/212; merged as `2f28df0d` | ☑ |
| Merge | #506 merged `2f28df0d`; fg-131 D1 closed; fg-132 D1-D2 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Abort superseded reads with an `AbortSignal` instead of ignoring the result | self | Performance | follow-up; the API client does not thread a signal today | open |
| D2 | Disable the filter while a force is in flight, so the overlap cannot happen at all | self | UX | follow-up; the sequence token already keeps the result correct | open |

## Decisions needed from the user

*None; ignoring stale completions is the smallest fix and keeps the UI responsive.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
