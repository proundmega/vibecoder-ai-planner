---
id: "fg-180"
title: "Storage Observability: Host Metrics, Counters and Docker Inventory"
status: in_review
priority: "P2"
effort: "Medium"
scope: "Agent"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 670
branch: "feat/fg-180-storage-observability"
depends_on: ["fg-44", "fg-59"]
---

# 00 — Storage Observability: Host Metrics, Counters and Docker Inventory (fg-180)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-44 D12 left host free bytes/inodes and aggregate refresh/cleanup/orphan
counters out of `storage.*` events, and fg-59 D1 left Docker image/container/log
inventory beyond weekly dangling-image pruning. Operators could see percentages
only under pressure and had no bounded live view of Docker disk usage. This
suite closes both deferred items with additive, bounded, read-only observability;
no destructive prune behavior or database migration is added.

## Readiness gate (before implementation)

- [x] `01` has numbered `FR*`/`NFR*`, each with a testable acceptance statement.
- [x] `01` has assumptions and change impact; `02` has the current-state audit
      and design, plus failure modes and security for high risk.
- [x] `03` has a verification-matrix row for every requirement; tests carry the
      requirement ID.
- [x] Deferred register and decisions are complete; dependent suites are
      reconciled (fg-44 D12 and fg-59 D1 linked).
- [x] Review policy is applied and status evidence matches the current status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #670 (bundled planning + implementation, open/unmerged) | ☐ |
| Implementation in review | PR #670 on branch `feat/fg-180-storage-observability` (code head `18553863`; docs follow-up below) | ☑ |
| Verification results | `03` Results rows (2026-12-30): agent 1805 tests, backend targeted 29 tests, shell 74/74 + 25/25, matrix 7/7 | ☑ |

## Deferred register (canonical)

Every deliberate omission and follow-up lives here exactly once. `01`, `02` and
`03` link here; they never paste this table.

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Per-container log/cpu/memory live streaming or backend Prometheus exporter | self | Observability | future ticket | open |
| D2 | Docker API (socket) inventory beyond bounded CLI commands and log-directory scanning | self | Observability | future ticket | open |
| D3 | Cross-process aggregation of worker cleanup counters on the supervisor | self | Observability | future ticket | open |
| D4 | Host free bytes/inodes and aggregate counters in `/api/v1/harness` dashboards/UI | self | Observability | future ticket | open |

## Decisions needed from the user

*No decisions require user input; the design follows existing fg-44/fg-58/fg-59
storage patterns and keeps all changes additive, bounded and read-only.*

## Completion gate

- [x] Every requirement is met within the documented scope.
- [x] `03` matrix is green and has a dated Results row (see `03`).
- [x] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.
- [x] Deferred register reflects what was actually left out.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
