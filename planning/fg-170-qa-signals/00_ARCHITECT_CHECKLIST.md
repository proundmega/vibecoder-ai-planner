---
id: "fg-170"
title: "QA Signals: Structured Bug-Fix Signal and Flakiness Retry/Quarantine"
status: in_review
priority: "P1"
effort: "Medium"
scope: "Both"
template: full
risk: "high"
created: "2026-12-30"
updated: "2026-12-30"
pr: 656
branch: "feat/fg-170-qa-signals"
depends_on: ["fg-159", "fg-39", "fg-41"]
---

# 00 — QA Signals (fg-170)

> **Full suite.** Owns status, evidence, readiness/completion gates, deferred
> scope and user decisions. Requirements live in `01`, design in `02`,
> verification/results in `03`.

## Why this ticket exists

fg-159 shipped opt-in behavioral QA verification but left two follow-ups in
its deferred register. D4 detected bug fixes from title/description keywords,
which can misclassify tickets and skip or over-apply base-ref reproduction.
D3 had no bounded retry/quarantine policy for transient QA errors, timeouts or
failed jobs, so a flaky QA error was terminal while repeated reruns could burn
compute without an auditable cooldown.

## Relationships

- **`fg-159`:** implements its D3 and D4 follow-ups without rewriting that
  suite's history or changing QA-disabled behavior. QA `PASS` remains the only
  verdict that satisfies required-QA gating.
- **`fg-39` / `fg-34`:** extends the strict repo-profile `qa` block and agent
  `RepoProfile` mirror with bounded retry/quarantine policy.
- **`fg-41` / `fg-42`:** adds audit event types and keeps all stored/emitted
  payloads bounded and redacted.
- **`fg-45` / `fg-51` / `fg-139`:** ticket bug-fix signal is additive metadata;
  planning/readiness/merge/autonomy contracts are unchanged.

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
| Plan and implementation | PR #656 (`feat/fg-170-qa-signals`): implementation `d78e3e77`, Round 1 review fix `cad1b754` (planning docs updated in head commit) | ☑ |
| Verification results | `03` Results row (2026-12-30): `bash scripts/verify-local.sh`, `node planning/verify-matrix.js --suite fg-170 --timeout 900` (3/3), full backend Jest (297 suites / 3943 tests) and real-PG `qaVerifications.integration.test.js` (7/7 on `pgvector/pgvector:pg17`, migration 102 rollback/reapply) passed | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Project-wide quarantine scope and an explicit operator release/override action/UI; v1 quarantines per ticket/head with TTL expiry and no force-release route | self | Operations | follow-up | open |
| D2 | Finer retry classification and lease-expiry policy integration; v1 retries completed `error` verdicts and a bounded set of retryable failed-job error codes, while expired claims keep the existing fixed reclaim cap | self | Reliability | follow-up | open |
| D3 | Purge/archival retention for released quarantine rows and QA retry trend/quarantine dashboards (folds into fg-46/fg-37 observability) | self | Observability | follow-up | open |
| D4 | Automatic planning-document bug-fix inference (e.g. planning file frontmatter); v1 uses the explicit ticket tri-state field plus the bounded legacy keyword fallback when absent | self | Quality | follow-up | open |

## Decisions needed from the user

*No blocking decisions: default policy keeps automatic QA retries off
(`max_retries=0`), quarantine is conservative (`threshold=3`, `ttl=60m`, `0`
disables), and QA required-pass gating remains authoritative.*

## Completion gate

- [x] Every requirement is met and traced in `03`.
- [x] `03` matrix is green and has a dated Results row.
- [x] Additive migration has rollback and QA-disabled behavior is unchanged.
- [x] No non-waived `missing`/`partial` requirement remains.
- [ ] `status: done` only after the implementation PR merges and is moved to `DONE/`.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved and deferred register is current.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
