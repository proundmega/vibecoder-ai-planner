---
id: "fg-48"
title: "Planning Claim Verification"
status: done
priority: "P2"
effort: "Medium"
scope: "Infra"
created: "2026-11-03"
updated: "2026-12-08"
pr: 471
branch: "feat/fg-48-planning-claim-checks"
depends_on: ["fg-31", "fg-47"]
---

# 00 — Planning Claim Verification (fg-48)

> **Owns:** status, deferred scope, user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix
> (`03`), exact file operations (`04`).

**Honest scope:** a script can verify structured claims and invariants. It
cannot understand design prose or decide whether a design is correct. This
ticket builds the former; the reviewer and human keep the latter.

## Why this ticket exists

Planning docs drift in ways that are mechanically checkable: a suite says
`done` while the implementation is a plan, a row says `Merged` when only the
planning PR merged, a matrix omits a requirement, a done suite keeps empty
results, or prose claims "one open follow-up" while the register has seven.
`check-planning.js` now covers the easy structural cases. A richer
`check-claims` pass can verify a small, explicit evidence table and the index
labels without pretending to read the author's mind.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #471 (plan and implementation together), merged `5fef9c05` | ☑ |
| Implementation merged | `5fef9c05` (merged as #471) | ☑ |
| Verification results | `03` → Results (30/30 tests; post-merge planning 12 suites; repo 0 failures, 2 warnings) | ☑ |

## Readiness gate

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement
- [x] `02` records the feasibility limits and the chosen design
- [x] `03` has a verification-matrix row for every `FR*`/`NFR*`
- [x] Deferred register below is complete
- [x] The design does not attempt NLP/prose understanding

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Prose/NLP claim extraction | self | Tooling | none — deliberately out of scope | open |
| D2 | GitHub PR/commit existence resolution | self | Integration | `--resolve-remote` | done (fg-48) |
| D3 | Cross-suite semantic/design validation | self | Tooling | reviewer/human, not a script | open |
| D4 | Auto-fix stale labels/prose | self | Tooling | none — keep the checker read-only | open |
| D5 | Jenkins/pre-commit integration | self | CI | Jenkins Planning Check + `verify-local.sh` | done (fg-48) |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Scope | structural evidence only / prose NLP | structural evidence only | Structural evidence only (implemented) |
| 2 | Failure mode | fail hard invariants + warn heuristics / warn only | fail hard, warn heuristics | Hard rules fail; heuristics warn; `--strict` promotes |
| 3 | Evidence source | `00` Status evidence + `03` Results/matrix + indexes | that set | That set (implemented) |

## Completion gate

- [x] Every `FR*`/`NFR*` acceptance statement in `01` is met
- [x] Verification matrix in `03` is green and has a row for every requirement
- [x] `03` Results has a dated, non-placeholder row
- [x] `status` is `done` only after the implementation PR merged, and `pr` is set
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match `00`
- [x] Review record in `03` shows all blocking findings resolved
- [x] Deferred register reflects what was actually left out
