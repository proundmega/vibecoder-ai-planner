#!/usr/bin/env bash
# Local fast regression gate for evaluation reports (fg-37 FR8/NFR6/NFR4;
# CI wiring completed by fg-172 FR2/NFR2).
#
# Compares a candidate JSON or Markdown evaluation report with a baseline and
# fails closed when pass rate drops or average cost rises beyond the configured
# thresholds. The Jenkinsfile 'Eval Regression Gate' stage runs this script on
# fixed committed fixtures plus scripts/eval-gate.test.sh, with explicit default
# thresholds and bounded summary-only output (never report contents or secrets).
#
# Usage: scripts/eval-gate.sh --baseline <report.json|report.md> \\
#                              --candidate <report.json|report.md>
#
# Environment:
#   EVAL_MAX_PASS_RATE_DROP   default 0.05 (must be finite, 0..1)
#   EVAL_MAX_COST_INCREASE    default 0.20 (must be finite, >=0)
#
# Exit codes: 0 within thresholds, 1 gate breach or incomplete report,
#             2 usage/input/threshold error.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: scripts/eval-gate.sh --baseline <report.json|report.md> --candidate <report.json|report.md>

Environment:
  EVAL_MAX_PASS_RATE_DROP   max allowed pass-rate drop (default 0.05, 0..1)
  EVAL_MAX_COST_INCREASE    max allowed relative average-cost increase (default 0.20)
USAGE
}

BASELINE=""
CANDIDATE=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --baseline|-b)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "eval-gate: error: --baseline requires a path" >&2
        exit 2
      fi
      BASELINE="$2"
      shift 2
      ;;
    --candidate|-c)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "eval-gate: error: --candidate requires a path" >&2
        exit 2
      fi
      CANDIDATE="$2"
      shift 2
      ;;
    --baseline=*)
      BASELINE="${1#*=}"
      shift
      ;;
    --candidate=*)
      CANDIDATE="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "eval-gate: error: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$BASELINE" ] || [ -z "$CANDIDATE" ]; then
  echo "eval-gate: error: --baseline and --candidate are required" >&2
  usage >&2
  exit 2
fi
for report in "$BASELINE" "$CANDIDATE"; do
  if [ ! -f "$report" ] || [ ! -r "$report" ]; then
    echo "eval-gate: error: report file is missing or unreadable: $report" >&2
    exit 2
  fi
done
if ! command -v node >/dev/null 2>&1; then
  echo "eval-gate: error: node is required to evaluate reports" >&2
  exit 2
fi

BASELINE_REPORT="$BASELINE" CANDIDATE_REPORT="$CANDIDATE" node <<'NODE'
const fs = require('fs');

function failConfig(message) {
  console.error(`eval-gate: error: ${message}`);
  process.exit(2);
}

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseThreshold(name, fallback, max) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const text = raw.trim();
  if (!NUMBER_PATTERN.test(text)) {
    failConfig(`${name} must be a finite non-negative number`);
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) {
    failConfig(`${name} must be a finite non-negative number`);
  }
  if (max !== undefined && value > max) {
    failConfig(`${name} must be a finite number between 0 and ${max}`);
  }
  return value;
}

const maxPassRateDrop = parseThreshold('EVAL_MAX_PASS_RATE_DROP', 0.05, 1);
const maxCostIncrease = parseThreshold('EVAL_MAX_COST_INCREASE', 0.20);

function parseMetric(value, field, reportPath) {
  if (value === null || value === undefined) return null;
  let parsed;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (text === '' || text.toLowerCase() === 'null') return null;
    if (!NUMBER_PATTERN.test(text)) {
      failConfig(`invalid ${field} in report ${reportPath}`);
    }
    parsed = Number(text);
  } else {
    failConfig(`invalid ${field} in report ${reportPath}`);
  }
  if (!Number.isFinite(parsed)) {
    failConfig(`invalid ${field} in report ${reportPath}`);
  }
  return parsed;
}

function loadJsonReport(json, reportPath) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    failConfig(`report must be a JSON object: ${reportPath}`);
  }
  const aggregate = json.aggregate && typeof json.aggregate === 'object'
    ? json.aggregate : {};
  const passRate = parseMetric(
    aggregate.pass_rate !== undefined ? aggregate.pass_rate : json.pass_rate,
    'pass_rate', reportPath);
  const avgCost = parseMetric(
    aggregate.avg_cost_usd !== undefined ? aggregate.avg_cost_usd : json.avg_cost_usd,
    'avg_cost_usd', reportPath);
  let aborted = false;
  if (json.aborted !== undefined) {
    if (typeof json.aborted !== 'boolean') {
      failConfig(`invalid aborted field in report ${reportPath}`);
    }
    aborted = json.aborted;
  }
  if (json.abort_reason !== undefined && json.abort_reason !== null
      && typeof json.abort_reason !== 'string') {
    failConfig(`invalid abort_reason field in report ${reportPath}`);
  }
  let budgetCount = 0;
  if (aggregate.budget_exceeded_tasks !== undefined
      && aggregate.budget_exceeded_tasks !== null) {
    const value = aggregate.budget_exceeded_tasks;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      failConfig(`invalid budget_exceeded_tasks field in report ${reportPath}`);
    }
    budgetCount = value;
  }
  let budgetExceeded = json.abort_reason === 'budget_exceeded' || budgetCount > 0;
  if (Array.isArray(json.tasks)) {
    for (const task of json.tasks) {
      if (task === null || typeof task !== 'object' || Array.isArray(task)) continue;
      if (task.budget_exceeded !== undefined) {
        if (typeof task.budget_exceeded !== 'boolean') {
          failConfig(`invalid task budget_exceeded field in report ${reportPath}`);
        }
        if (task.budget_exceeded) budgetExceeded = true;
      }
    }
  }
  return { passRate, avgCost, aborted, budgetExceeded };
}

function loadMarkdownReport(raw, reportPath) {
  let passRate = null;
  let avgCost = null;
  let aborted = false;
  let budgetExceeded = false;
  let recognized = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/^#\s+Evaluation Report\b/.test(line)) recognized = true;
    let match = line.match(/^\|\s*pass_rate\s*\|\s*([^|]+?)\s*\|/i);
    if (match) {
      passRate = parseMetric(match[1], 'pass_rate', reportPath);
      recognized = true;
    }
    match = line.match(/^\|\s*avg_cost_usd\s*\|\s*([^|]+?)\s*\|/i);
    if (match) {
      avgCost = parseMetric(match[1], 'avg_cost_usd', reportPath);
      recognized = true;
    }
    match = line.match(/^-\s*Aborted:\s*(.*?)\s*$/i);
    if (match) {
      const value = match[1].toLowerCase();
      if (value !== 'true' && value !== 'false') {
        failConfig(`invalid Aborted value in report ${reportPath}`);
      }
      aborted = value === 'true';
      recognized = true;
    }
    match = line.match(/^-\s*Abort reason:\s*(.*?)\s*$/i);
    if (match) {
      if (match[1] === 'budget_exceeded') budgetExceeded = true;
      recognized = true;
    }
    match = line.match(/^-\s*Budget exceeded:\s*(.*?)\s*$/i);
    if (match) {
      const value = match[1].toLowerCase();
      if (value !== 'true' && value !== 'false') {
        failConfig(`invalid Budget exceeded value in report ${reportPath}`);
      }
      if (value === 'true') budgetExceeded = true;
      recognized = true;
    }
  }
  if (!recognized) {
    failConfig(`unrecognized report format: ${reportPath}`);
  }
  return { passRate, avgCost, aborted, budgetExceeded };
}

function loadReport(path) {
  let raw;
  try {
    raw = fs.readFileSync(path, 'utf8');
  } catch {
    failConfig(`report file is missing or unreadable: ${path}`);
  }
  if (raw.trim() === '') {
    failConfig(`report is empty: ${path}`);
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    let json;
    try {
      json = JSON.parse(trimmed);
    } catch {
      failConfig(`invalid JSON report: ${path}`);
    }
    const report = loadJsonReport(json, path);
    validateReportMetrics(report, path);
    return report;
  }
  const report = loadMarkdownReport(raw, path);
  validateReportMetrics(report, path);
  return report;
}

function validateReportMetrics(report, path) {
  if (report.passRate !== null
      && (report.passRate < 0 || report.passRate > 1)) {
    failConfig(`pass_rate must be between 0 and 1 in report ${path}`);
  }
  if (report.avgCost !== null && report.avgCost < 0) {
    failConfig(`avg_cost_usd must be non-negative in report ${path}`);
  }
}

const baseline = loadReport(process.env.BASELINE_REPORT);
const candidate = loadReport(process.env.CANDIDATE_REPORT);
const EPSILON = 1e-9;
const reasons = [];

if (baseline.aborted) reasons.push('baseline_aborted');
if (baseline.budgetExceeded) reasons.push('baseline_budget_exceeded');
if (candidate.aborted) reasons.push('candidate_aborted');
if (candidate.budgetExceeded) reasons.push('candidate_budget_exceeded');

let passRateDrop = null;
if (baseline.passRate === null) reasons.push('missing_baseline_pass_rate');
if (candidate.passRate === null) reasons.push('missing_candidate_pass_rate');
if (baseline.passRate !== null && candidate.passRate !== null) {
  passRateDrop = baseline.passRate - candidate.passRate;
  if (passRateDrop > maxPassRateDrop + EPSILON) {
    reasons.push('pass_rate_drop_exceeded');
  }
}

let costIncreaseRatio = null;
if (baseline.avgCost === null) reasons.push('missing_baseline_cost');
if (candidate.avgCost === null) reasons.push('missing_candidate_cost');
if (baseline.avgCost !== null && candidate.avgCost !== null) {
  if (baseline.avgCost === 0) {
    costIncreaseRatio = candidate.avgCost > 0 ? Infinity : 0;
  } else {
    costIncreaseRatio = (candidate.avgCost - baseline.avgCost) / baseline.avgCost;
  }
  if (costIncreaseRatio > maxCostIncrease + EPSILON) {
    reasons.push('cost_increase_exceeded');
  }
}

const fmt = (value) => (value === null ? 'n/a' : Number(value).toFixed(6));
const fmtRatio = (value) => (
  value === null ? 'n/a' : (Number.isFinite(value) ? Number(value).toFixed(6) : 'unbounded')
);

if (reasons.length > 0) {
  console.error(`eval-gate: FAIL (${reasons.join(', ')})`);
} else {
  console.log('eval-gate: PASS');
}
console.log(`baseline pass_rate=${fmt(baseline.passRate)} avg_cost_usd=${fmt(baseline.avgCost)}`);
console.log(`candidate pass_rate=${fmt(candidate.passRate)} avg_cost_usd=${fmt(candidate.avgCost)}`);
console.log(`pass_rate_drop=${fmt(passRateDrop)} max=${fmt(maxPassRateDrop)}`);
console.log(`cost_increase_ratio=${fmtRatio(costIncreaseRatio)} max=${fmt(maxCostIncrease)}`);
process.exit(reasons.length > 0 ? 1 : 0);
NODE
