---
id: "fg-165"
title: "Offline Completion-Judge Calibration Report"
status: in_review
priority: "P2"
effort: "Small"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-30"
updated: "2026-12-30"
pr: 651
branch: "feat/fg-165-judge-calibration-report"
depends_on: ["fg-37", "fg-161"]
---

# 00 — Offline Completion-Judge Calibration Report (fg-165)

> **Light suite.** Owns status, requirements, assumptions, change impact, gates,
> deferred scope and decisions. Design lives in `03` only when a step needs it.

## Why this ticket exists

fg-161 shipped an opt-in evidence completion judge, but calibrating its
`complete`/`score` verdicts against human-labeled samples was deferred to D2
(and shared with fg-37 D2). Without an offline report, teams cannot measure the
dangerous false-complete rate, compare judge score thresholds, or see missing
concepts before enabling the judge. This adds a pure, default-offline
calibration loader, metrics/sweep, redacted report and CLI with no live model
calls.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add a bounded strict loader for labeled completion-judge sample JSON (top-level array or `samples` object): each sample has a unique id, nullable `expected_complete` label (camelCase/snake_case aliases), optional bounded expected missing categories/codes, and judge verdict fields `complete` (boolean), `score` 0..1 and `missing` (bounded string list, required when `complete` is false); mix of flat and nested `judge`/`verdict` fields is rejected. Reject malformed/trailing/duplicate-key JSON, unknown fields, duplicate ids/items, control characters, files over 1 MiB and symlinks; sort samples by id. | Fixture loads with aliases and deterministic id order; malformed, alias-conflict, trailing, duplicate, oversize and symlink inputs are rejected with bounded errors. |
| FR2 | Compute raw TP/FP/FN/TN for `complete` as the positive class, precision/recall/F1/accuracy, the false-complete rate (`FP / (expected incomplete)`), expected-complete/incomplete counts, per-sample outcomes and bounded missing-item frequencies; missing/zero-label samples are unlabeled and excluded from metrics, and every metric/rate is null when its denominator is zero. | Fixture yields expected counts/rates, flags the incomplete-judged-complete sample as false complete; empty/unlabeled-only input yields null metrics and zero counts; large missing sets truncate deterministically. |
| FR3 | Sweep candidate score thresholds 0.0..1.0 in 0.1 steps, report each threshold's counts and metrics plus a deterministic recommendation (fewest false completes, then highest F1, then highest recall, then highest threshold; null when there are no labeled samples). Emit deterministic, length-bounded, secret-redacted JSON (`schema_version` 1) and Markdown reports covering summary, evidence table, sweep, missing frequencies and bounded per-sample outcomes. | Sweep has 11 candidates with expected counts and recommends the safest threshold for the fixture and edge cases; JSON/Markdown are deterministic, redact configured secrets and credential patterns, render `n/a` for null metrics and truncate large reports. |
| FR4 | Add an offline CLI entry (`GoalJudgeCalibrationCli <samples.json> [--output <report.json>] [--markdown <report.md>] [--help]`) that reads only the local sample file, writes reports or prints JSON, supports help/usage errors and returns non-zero on load/report failure with redacted errors. | CLI tests cover help/usage, stdout JSON, output file writing and redacted invalid-input failure, with no network or model call. |
| NFR1 | Calibration stays pure, deterministic and offline: no provider/network calls, no live model use or configuration changes, all loader bounds and report caps enforced, and existing agent suites remain green. | Repeated evaluation/report emission is byte-identical; redaction tests show no secrets in JSON/Markdown; full agent test suite passes with default-off harness behavior unchanged. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Labeled samples can be represented as a bounded JSON file with an `expected_complete` boolean and the existing judge verdict shape (`complete`/`score`/`missing`), optionally nested. | Loader would need another schema or source adapter. | `GoalJudgeCalibration` strict parser and fixture under `agent/src/test/resources/eval/judge-calibration/samples.json`. |
| A2 | Human labels and judge scores are sufficient to calibrate the binary completion decision; missing codes are descriptive frequencies only, not a second scored class. | Would require missing-code matching/recall metrics and labeled missing expectations. | FR2/FR3 tests; optional expected-missing codes are validated and reported per sample. |
| A3 | Offline calibration can stay a CLI/report artifact without reading harness events, calling a provider or changing runtime judge defaults. | Would expand scope into harness/provider integration and per-project policy wiring. | Code review of `agent/src/main/java/com/vibecode/agent/eval/GoalJudgeCalibration*.java`; full agent regression suite. |

## Change impact

Single-layer agent evaluation change: two new eval classes, one fixture and
one test class under `agent/`; no harness runtime defaults, backend, database,
API, frontend, migrations, credentials or live provider calls. Existing judge
configuration and harness behavior are unchanged; operators can run the offline
CLI separately against labeled samples.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed (or explicitly none) with a validation path.
- [x] The verification command/test is identified.
- [x] No API, database, auth, migration or agent-boundary change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | PR #651 (bundled with implementation) | ☐ |
| Implementation completed | PR #651 (`ec633963`, review fixes `c7d26bc4`, `c4719886`) | ☐ |
| Verification results | `03` Results row (2026-12-30) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Wire a calibrated judge score threshold into per-project autonomy/judge configuration and runner defaults (needs policy/audit design; keep judge behavior unchanged here) | self | Autonomy | none | open |
| D2 | Calibration drift dashboard/trends over stored judge events and automatic re-calibration jobs | self | Observability | fg-46 | open |

## Decisions needed from the user

*None. The calibration is offline-only, opt-in by running the CLI, and changes no runtime judge defaults.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [ ] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
