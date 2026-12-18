---
id: "fg-149"
title: "Live Jenkins Failure and Fix Drill"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-18"
pr: 592
branch: "feat/fg-149-ci-failure-fix-drill"
depends_on: ["fg-140", "fg-31", "fg-32", "fg-36", "fg-141", "fg-142", "fg-143", "fg-147"]
---

# 00 — Live Jenkins Failure and Fix Drill (fg-149)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The live validation proved the worker → live Jenkins → reconcile → reviewer
happy path (PR #25, build #7 success). It did not prove the failure branch:
a failed exact-SHA Jenkins check blocking the gate, bounded redacted failure
context reaching reviewer/fix workers, and a fix commit producing a new green
build that unblocks merge. The CI UI/build-status surface also needs a recorded
live check.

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
| Plan merged | PR #584 merged as `48e2480f` | ☑ |
| Implementation completed | PR #592 (`5fc2dd32`; merged `e0eca652`) | ☑ |
| Verification results | `bash scripts/jenkins/run-ci-drill.test.sh` 35 tests passed; `bash scripts/check-credential-hygiene.sh` clean (2405 tracked files); backend `mergeService`/`autonomyGate`/`ciRoutes` 77 passed; live disposable Jenkins job clone/prepare/restore/cleanup (deleted, Jenkins GET 404); live exact-SHA `94afd7bc...` failure build #1 FAILURE and restored green build #2 SUCCESS; live pilot `verify-fix` on ticket 1 (gate success, check success, build #7 success, 3831-char bounded log, `ci.log_read` audit metadata limit=4096/returned=3831/truncated=false); full live failed-SHA broker/reviewer/fix/UI drill on disposable project 12 / ticket 3 / job `fg149-drill-1797610502307` / PR #26: SHA `8f210e4c...` failure build #1 FAILURE with gate failure/check_failed, merge 409, bounded log 4052 chars, bounded agent `ci.log_read` (limit 2048/returned 2048/truncated true) for reviewer and fix worker; fix SHA `3f51a177...` build #2 SUCCESS with gate success; UI Cypress 3/3 (CI panel and ticket detail, token hidden); sentinel scan 6 secrets 0 hits; cleanup complete (PR/branch/job/project/ticket/config removed, 36 append-only `harness_events` retained, runtime restored); follow-up `/git/:projectId/reviews` 500 and missing ticket CI panel tracked for separate fix PR | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Multi-failure/parallel ticket drill against a second CI provider | self | Providers | fg-140 D3 | open |

## Decisions needed from the user

*No decision blocks the drill; a disposable job/marker is used without touching production projects.*

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
