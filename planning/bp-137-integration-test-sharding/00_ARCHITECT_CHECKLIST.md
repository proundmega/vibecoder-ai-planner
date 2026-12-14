---
id: "bp-137"
title: "Shard the Jenkins integration stage across four test containers and databases"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Infra"
template: full
risk: "high"
created: "2026-12-11"
updated: "2026-12-14"
pr: 548
branch: "feat/bp-137-ci-shards"
depends_on: ["bp-110", "bp-135", "bp-136"]
---

# 00 — Shard the Jenkins integration stage across four test containers and databases (bp-137)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

The `Integration Tests` stage is the longest single stage of the `master`
pipeline: about 172 s at 10 concurrent builds on `jenkins-builder-1`, of which
about 113 s is the Jest suite. `jest.integration.config.js` sets
`maxWorkers: 1`, and `docker-compose.test.yml` caps the `test` container at
1 CPU / 512 MB, so the 38 suites (37 passed + 1 skipped) / 312 tests
(311 passed + 1 skipped) run one file at a time even when
the host has idle cores. This ticket shards the Jest suite across four one-off
`test` containers, each with its own ephemeral Postgres database, while keeping
the 1 CPU / 512 MB limit per container and running the curl suite once.

The shard count is a build parameter so the 10-way stress case can use two
shards without a code change. Four shards is the default requested by the user;
512 MB is kept per shard.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for medium/high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled.
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #544 | ☑ |
| Implementation in review | PR #548 (`8a4dd810`) | ☑ |
| Implementation merged | pending | ☐ |
| Verification results | `03` Results: 4/2/1, 3-shard rejection, empty→4, 5-way, 10-way | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02`,
`03` and `04` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Raise the per-shard memory limit above 512 MB only if the pilot shows OOM or GC pressure; the user chose 512 MB for now. | self | Resource | bp-137 follow-up | open |
| D2 | Pre-migrate a template database and add a skip/fast path so `setup.js` does not re-run the full migration chain per test file; sharding distributes, not reduces, those bootstraps. | self | Performance | bp-137 follow-up | open |
| D3 | Balance shards by measured runtime instead of Jest `--shard` file order; the large `role-system`, `harnessRuns` and `gitWebhookReceiver` files can skew a split. | self | Performance | bp-137 follow-up | open |
| D4 | Make the shard count dynamic from executor load instead of the fixed 4/2/1 parameter. | self | Operability | bp-137 follow-up | open |
| D5 | Parallelize the curl suite; it is stateful and only about 18–22 s, so it stays serial here. | self | Performance | bp-137 follow-up | open |
| D6 | Run multiple Jest workers in one container (requires >1 CPU and per-worker databases/schemas). | self | Performance | bp-137 follow-up | open |
| D7 | Commit a reusable 1/5/10 integration-shard benchmark job/script; the first pilot uses the existing external runner and records results in `03`. | self | Testing | bp-137 follow-up | open |
| D8 | Anchor `jest.config` `testPathIgnorePatterns` (e.g. `<rootDir>/src/__tests__/integration/`) so a branch or workspace path containing `integration` cannot hide the backend unit suite; this ticket's first branch name hit the substring ignore and failed with "No tests found". | self | Testing | bp-137 follow-up | open |
| D9 | Add a real local `--only` smoke (or a fake-token path that exercises the curl suites); the hermetic regression only proves the post-Jest seed/login phase is reached. | self | Testing | bp-137 follow-up | open |
| D10 | Capture per-shard peak RSS during the 10-way pilot (cgroup `memory.peak` or `docker stats`); current NFR3 evidence is the enforced 512 MB cap plus no OOM/exit 137. | self | Observability | bp-137 follow-up | open |
| D11 | Rerun the 2-shard 10-way control on an idle host; the first run was staggered by background Cypress jobs (first 7 avg 507 s, last 3 avg 900 s), so the clean 4-vs-2 comparison is incomplete. | self | Performance | bp-137 follow-up | open |

States: `open`, `scheduled`, `done`, `dropped`.

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Default shard count | 4 / 2 / 1 | 4 | 4 (user, 2026-12-11) |
| 2 | Per-shard memory limit | 512 MB / 1 GB | 512 MB | 512 MB (user, 2026-12-11) |
| 3 | 10-way fallback | 4 / 2 | Keep 4 unless the 10-way pilot regresses | 4 stayed default: 10-way avg 538.8 s vs 544.9 s baseline; 2 remains the fallback (2026-12-14) |

No other decisions require user input; the design follows the existing
Jenkins/Docker Compose and `run.sh` patterns.

## Completion gate

- [ ] Every requirement is met.
- [ ] `03` matrix is green and has a dated Results row.
- [ ] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [ ] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [ ] Review record shows all blocking findings resolved.
- [ ] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
