---
id: "fg-141"
title: "Compose CI Runtime Environment Wiring"
status: done
priority: "P1"
effort: "Small"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-17"
updated: "2026-12-30"
pr: 585
branch: "feat/fg-145-fg140-closeout"
depends_on: ["fg-140", "fg-145"]
---

# 00 — Compose CI Runtime Environment Wiring (fg-141)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The live Jenkins validation needed a temporary Compose override because the
root Compose stack did not forward `CI_*` settings to the API or manager, and
the manager did not receive `ENCRYPTION_KEY` needed to decrypt project Jenkins
credentials during reconciliation. A stock deployment should need no override
file.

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
| Implementation merged | PR #585 (`df7dd963`, includes `6e017b6e`; merged `d49f7ccb`) | ☑ |
| Verification results | Backend `npm test` 236 suites / 3362 tests passed; `composeCiConfig.test.js` + `managerJobs.test.js` + `ciBuildReconciler.test.js` passed; real-PG `ciJenkins` passed on disposable PostgreSQL; `npm run lint` 0 errors; planning checks passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Surface effective CI runtime settings in health/readiness diagnostics | self | Observability | fg-141 follow-up | open |

## Decisions needed from the user

*No decisions require user input; defaults keep CI disabled unless explicitly enabled.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
