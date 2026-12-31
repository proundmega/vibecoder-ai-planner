---
id: "fg-159"
title: "Behavioral QA Verification"
status: done
priority: "P1"
effort: "Large"
scope: "Both"
template: full
risk: "high"
created: "2026-12-29"
updated: "2026-12-30"
pr: 643
branch: "feat/fg-159-behavioral-qa-verification"
depends_on: ["fg-31", "fg-32", "fg-34", "fg-36", "fg-39", "fg-41", "fg-42", "fg-51"]
---

# 00 — Behavioral QA Verification (fg-159)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The harness verifies changes with tests/lint/typecheck and a reviewer reads the
diff, but no pass boots the changed software and exercises the affected behavior
as a user or API client would. Unit tests can pass while the app fails to start
or the changed endpoint/UI flow is broken. OpenHands' QA layer closes that gap:
run the software, gather evidence, and report `PASS`/`FAIL`/`PARTIAL`.

## Relationships

- **`fg-31`/`fg-32`:** review/fix loop stays authoritative; QA is an independent
  pass with its own verdict and can hand failures to the existing fix request path.
- **`fg-39`/`fg-34`:** backend + agent `RepoProfile` (strict Jackson, unknown
  fields fail) provide image/setup/services/env and sandbox isolation; QA adds
  an optional `qa` block mirrored/validated in both models and reuses them.
- **`fg-41`/`fg-42`/`fg-38`:** events, redaction/privacy and budgets apply to QA
  reports, transcripts and model usage; QA adds no separate execution boundary.
- **`fg-36`/`fg-51`/`fg-139`:** merge/queue, traceability and autonomy gates remain
  authoritative; QA never approves, merges, deploys or pushes.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #637 merged as `2f66e880` | ☑ |
| Implementation merged | PR #643 (`fc923084`; merged `1dfb814e`) | ☑ |
| Verification results | `bash scripts/verify-local.sh` passed after review + follow-up fixes: backend 282 suites / 3792 tests, frontend 94 files / 904 tests, contract 42, agent 1722 tests (10 skipped), planning checks + generated API artifacts; real-PG `qaVerifications.integration.test.js` 4/4 passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Built-in browser/VNC/screenshot diff tooling inside the QA sandbox; v1 can run repo-provided E2E/browser commands when available | self | Testing | follow-up | open |
| D2 | Visual regression baselines and cross-browser matrix | self | Testing | follow-up | open |
| D3 | Per-project QA flakiness quarantine/retry policy; QA trend dashboards fold into fg-46/fg-37 observability | self | Observability | follow-up | open |
| D4 | Replace the title/description keyword heuristic for bug-fix base reproduction with an explicit structured bug-fix signal from the ticket/planning schema | review | Quality | follow-up | open — current keyword detection remains bounded and only affects base-ref reproduction |

## Decisions needed from the user

*No blocking decisions: QA is disabled by default in repo profiles and never edits,
pushes, approves or merges. Fail/partial feedback to the fix loop and required-pass
gating are opt-in per profile; existing review/merge/autonomy gates remain
authoritative.*

## Completion gate

- [x] Every requirement is met and traced in `03` at the reviewed SHA.
- [x] `03` matrix is green and has a dated Results row.
- [x] Additive migration has rollback and QA-disabled behavior is unchanged.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merges and is moved to `DONE/`.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved and deferred register is current.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
