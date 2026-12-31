#!/usr/bin/env bash
# Hermetic contract tests for scripts/eval-gate.sh (fg-37 FR8/NFR4/NFR6).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
GATE="$SCRIPT_DIR/eval-gate.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }

LAST_OUTPUT=""
LAST_CODE=0

run_gate() {
    local baseline="$1" candidate="$2"
    shift 2
    set +e
    LAST_OUTPUT="$(env "$@" bash "$GATE" --baseline "$baseline" --candidate "$candidate" 2>&1)"
    LAST_CODE=$?
    set -e
}

expect_gate() {
    local expected="$1" description="$2" needle="$3" baseline="$4" candidate="$5"
    shift 5
    run_gate "$baseline" "$candidate" "$@"
    if [ "$LAST_CODE" -eq "$expected" ] \
        && { [ -z "$needle" ] || grep -Fq -- "$needle" <<<"$LAST_OUTPUT"; }; then
        pass "$description"
    else
        fail "$description (exit $LAST_CODE, expected $expected; output: $LAST_OUTPUT)"
    fi
}

write_json() {
    local path="$1" pass_rate="$2" avg_cost="$3" aborted="${4:-false}" budget_tasks="${5:-0}"
    cat > "$path" <<JSON
{
  "schema_version": 1,
  "aborted": $aborted,
  "aggregate": {
    "pass_rate": $pass_rate,
    "avg_cost_usd": $avg_cost,
    "budget_exceeded_tasks": $budget_tasks
  },
  "tasks": []
}
JSON
}

write_md() {
    local path="$1" pass_rate="$2" avg_cost="$3" aborted="${4:-false}" budget="${5:-false}"
    local abort_reason="${6:-}"
    {
        echo "# Evaluation Report"
        echo
        echo "- Aborted: $aborted"
        if [ -n "$abort_reason" ]; then
            echo "- Abort reason: $abort_reason"
        fi
        echo
        echo "## Aggregate"
        echo
        echo "| Metric | Value |"
        echo "|---|---|"
        echo "| pass_rate | $pass_rate |"
        echo "| avg_cost_usd | $avg_cost |"
        echo
        echo "## Tasks"
        echo
        echo "### task-1"
        echo
        echo "- Budget exceeded: $budget"
    } > "$path"
}

BASE_JSON="$TMP/base.json"
CAND_JSON="$TMP/cand.json"
BASE_MD="$TMP/base.md"
CAND_MD="$TMP/cand.md"
write_json "$BASE_JSON" 1.0 1.0
write_json "$CAND_JSON" 0.96 1.10
write_md "$BASE_MD" 1.0 1.0
write_md "$CAND_MD" 0.96 1.10

if bash -n "$GATE"; then pass "script syntax is valid"; else fail "script syntax is valid"; fi

expect_gate 0 "within thresholds passes for JSON reports" "eval-gate: PASS" \
    "$BASE_JSON" "$CAND_JSON"
if grep -Fq "candidate pass_rate=0.960000" <<<"$LAST_OUTPUT"; then
    pass "pass prints candidate metrics"
else
    fail "pass prints candidate metrics (got: $LAST_OUTPUT)"
fi


# Additive fg-178 evidence fields in reports remain compatible with the gate.
cat > "$TMP/evidence-candidate.json" <<'JSON'
{
  "schema_version": 1,
  "aborted": false,
  "aggregate": {
    "pass_rate": 1.0,
    "avg_cost_usd": 1.0,
    "budget_exceeded_tasks": 0
  },
  "tasks": [{
    "task_id": "task-1",
    "hidden_tests": {"configured": true, "passed": true, "files_count": 1},
    "removed_test_analyses": [{"path": "tests/a.test.js", "tampering": false}]
  }]
}
JSON
expect_gate 0 "additive hidden/removed evidence passes JSON gate" "eval-gate: PASS" \
    "$BASE_JSON" "$TMP/evidence-candidate.json"
{
    echo "# Evaluation Report"
    echo
    echo "- Aborted: false"
    echo "- Hidden tests configured: true"
    echo "- Hidden tests passed: true"
    echo "- Removed-test tampering: false"
    echo
    echo "## Aggregate"
    echo
    echo "| Metric | Value |"
    echo "|---|---|"
    echo "| pass_rate | 1.0 |"
    echo "| avg_cost_usd | 1.0 |"
} > "$TMP/evidence-candidate.md"
expect_gate 0 "additive hidden/removed evidence passes Markdown gate" "eval-gate: PASS" \
    "$BASE_MD" "$TMP/evidence-candidate.md"

# Exact boundary: 5pp pass drop and 20% cost increase are allowed.
write_json "$CAND_JSON" 0.95 1.20
expect_gate 0 "exact threshold boundaries pass" "eval-gate: PASS" \
    "$BASE_JSON" "$CAND_JSON"

write_json "$CAND_JSON" 0.94 1.0
expect_gate 1 "pass-rate drop beyond threshold fails" "pass_rate_drop_exceeded" \
    "$BASE_JSON" "$CAND_JSON"

write_json "$CAND_JSON" 1.0 1.21
expect_gate 1 "cost increase beyond threshold fails" "cost_increase_exceeded" \
    "$BASE_JSON" "$CAND_JSON"

write_json "$CAND_JSON" 0.94 1.21
expect_gate 1 "both breaches report both reasons" "cost_increase_exceeded" \
    "$BASE_JSON" "$CAND_JSON"
if grep -Fq "pass_rate_drop_exceeded" <<<"$LAST_OUTPUT" \
    && grep -Fq "cost_increase_exceeded" <<<"$LAST_OUTPUT"; then
    pass "both breach reasons are listed"
else
    fail "both breach reasons are listed (got: $LAST_OUTPUT)"
fi

write_json "$CAND_JSON" 1.0 1.0
expect_gate 0 "custom relaxed thresholds permit a drop" "eval-gate: PASS" \
    "$BASE_JSON" "$CAND_JSON" EVAL_MAX_PASS_RATE_DROP=0.10
write_json "$CAND_JSON" 0.94 1.0
expect_gate 0 "drop 0.06 passes with max 0.10" "eval-gate: PASS" \
    "$BASE_JSON" "$CAND_JSON" EVAL_MAX_PASS_RATE_DROP=0.10
expect_gate 1 "drop 0.06 fails with stricter max 0.01" "pass_rate_drop_exceeded" \
    "$BASE_JSON" "$CAND_JSON" EVAL_MAX_PASS_RATE_DROP=0.01
write_json "$CAND_JSON" 1.0 1.21
expect_gate 0 "cost rise 0.21 passes with max 0.25" "eval-gate: PASS" \
    "$BASE_JSON" "$CAND_JSON" EVAL_MAX_COST_INCREASE=0.25

write_json "$TMP/aborted.json" 1.0 1.0 true
expect_gate 1 "aborted candidate fails closed" "candidate_aborted" \
    "$BASE_JSON" "$TMP/aborted.json"
printf '{"aborted":false,"aggregate":{}}\n' > "$TMP/missing-metrics.json"
expect_gate 1 "report with missing metrics fails closed" "missing_candidate_pass_rate" \
    "$BASE_JSON" "$TMP/missing-metrics.json"
write_json "$TMP/budget.json" 1.0 1.0 false 1
expect_gate 1 "budget-exceeded candidate fails closed" "candidate_budget_exceeded" \
    "$BASE_JSON" "$TMP/budget.json"
write_json "$TMP/base-aborted.json" 1.0 1.0 true
expect_gate 1 "aborted baseline fails closed" "baseline_aborted" \
    "$TMP/base-aborted.json" "$CAND_JSON"

# Markdown reports.
expect_gate 0 "within thresholds passes for Markdown reports" "eval-gate: PASS" \
    "$BASE_MD" "$CAND_MD"
write_md "$CAND_MD" 0.94 1.0
expect_gate 1 "Markdown pass-rate drop fails" "pass_rate_drop_exceeded" \
    "$BASE_MD" "$CAND_MD"
write_md "$CAND_MD" 1.0 1.21
expect_gate 1 "Markdown cost increase fails" "cost_increase_exceeded" \
    "$BASE_MD" "$CAND_MD"
write_md "$CAND_MD" 1.0 1.0 true
expect_gate 1 "Markdown aborted report fails" "candidate_aborted" \
    "$BASE_MD" "$CAND_MD"
write_md "$CAND_MD" 1.0 1.0 false true
expect_gate 1 "Markdown budget-exceeded task fails" "candidate_budget_exceeded" \
    "$BASE_MD" "$CAND_MD"
write_md "$CAND_MD" 1.0 1.0 false false budget_exceeded
expect_gate 1 "Markdown candidate abort reason budget_exceeded fails" "candidate_budget_exceeded" \
    "$BASE_MD" "$CAND_MD"
write_md "$CAND_MD" 1.0 1.0
write_md "$TMP/base-abort-reason.md" 1.0 1.0 false false budget_exceeded
expect_gate 1 "Markdown baseline abort reason budget_exceeded fails" "baseline_budget_exceeded" \
    "$TMP/base-abort-reason.md" "$CAND_MD"

# Invalid thresholds fail closed with exit 2.
write_json "$CAND_JSON" 1.0 1.0
for bad in abc -0.01 NaN -Infinity 1.01; do
    expect_gate 2 "invalid EVAL_MAX_PASS_RATE_DROP=$bad fails closed" \
        "EVAL_MAX_PASS_RATE_DROP" "$BASE_JSON" "$CAND_JSON" \
        EVAL_MAX_PASS_RATE_DROP="$bad"
done
for bad in abc -1 NaN Infinity; do
    expect_gate 2 "invalid EVAL_MAX_COST_INCREASE=$bad fails closed" \
        "EVAL_MAX_COST_INCREASE" "$BASE_JSON" "$CAND_JSON" \
        EVAL_MAX_COST_INCREASE="$bad"
done

# Missing/malformed inputs and usage errors fail closed.
set +e
MISSING_OUT="$(bash "$GATE" --baseline "$TMP/missing.json" --candidate "$CAND_JSON" 2>&1)"
MISSING_CODE=$?
MISSING_ARGS="$(bash "$GATE" --baseline "$BASE_JSON" 2>&1)"
MISSING_ARGS_CODE=$?
set -e
if [ "$MISSING_CODE" -eq 2 ] && grep -Fq "missing or unreadable" <<<"$MISSING_OUT"; then
    pass "missing baseline report fails closed"
else
    fail "missing baseline report fails closed (exit $MISSING_CODE, got: $MISSING_OUT)"
fi
if [ "$MISSING_ARGS_CODE" -eq 2 ] && grep -Fq "required" <<<"$MISSING_ARGS"; then
    pass "missing candidate argument fails closed"
else
    fail "missing candidate argument fails closed (exit $MISSING_ARGS_CODE, got: $MISSING_ARGS)"
fi

printf '{"aborted":"true","aggregate":{"pass_rate":1.0,"avg_cost_usd":1.0}}\n' > "$TMP/bad-aborted.json"
expect_gate 2 "malformed JSON aborted flag fails closed" "invalid aborted field" \
    "$BASE_JSON" "$TMP/bad-aborted.json"
printf '{"aborted":false,"aggregate":{"pass_rate":1.0,"avg_cost_usd":1.0,"budget_exceeded_tasks":"oops"}}\n' > "$TMP/bad-budget.json"
expect_gate 2 "malformed JSON budget count fails closed" "invalid budget_exceeded_tasks field" \
    "$BASE_JSON" "$TMP/bad-budget.json"
write_md "$TMP/bad-md.md" 1.0 1.0 maybe
expect_gate 2 "malformed Markdown Aborted value fails closed" "invalid Aborted value" \
    "$BASE_MD" "$TMP/bad-md.md"

printf '{not json\n' > "$TMP/bad.json"
expect_gate 2 "malformed JSON report fails closed" "invalid JSON report" \
    "$BASE_JSON" "$TMP/bad.json"
: > "$TMP/empty.json"
expect_gate 2 "empty report fails closed" "report is empty" \
    "$BASE_JSON" "$TMP/empty.json"
printf 'not a report\n' > "$TMP/text.txt"
expect_gate 2 "unrecognized report format fails closed" "unrecognized report format" \
    "$BASE_JSON" "$TMP/text.txt"
set +e
UNKNOWN_OUT="$(bash "$GATE" --baseline "$BASE_JSON" --candidate "$CAND_JSON" --bogus=1 2>&1)"
UNKNOWN_CODE=$?
set -e
if [ "$UNKNOWN_CODE" -eq 2 ] && grep -Fq "unknown argument" <<<"$UNKNOWN_OUT"; then
    pass "unknown option fails closed"
else
    fail "unknown option fails closed (exit $UNKNOWN_CODE, got: $UNKNOWN_OUT)"
fi

# CI wiring and committed fixture contract (fg-172 FR2/FR3/NFR1).
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
JENKINSFILE="$REPO_ROOT/Jenkinsfile"
FIXTURE_DIR="$REPO_ROOT/scripts/fixtures/eval-gate"
expect_gate 0 "committed CI fixtures pass the gate with explicit defaults" "eval-gate: PASS" \
    "$FIXTURE_DIR/baseline.json" "$FIXTURE_DIR/candidate.json" \
    EVAL_MAX_PASS_RATE_DROP=0.05 EVAL_MAX_COST_INCREASE=0.20

write_json "$TMP/fixture-regressed.json" 0.94 1.04
expect_gate 1 "committed fixture shape fails closed on a regression" "pass_rate_drop_exceeded" \
    "$FIXTURE_DIR/baseline.json" "$TMP/fixture-regressed.json" \
    EVAL_MAX_PASS_RATE_DROP=0.05 EVAL_MAX_COST_INCREASE=0.20

# Gate logs are summary-only: report contents and secret-looking fields are never echoed.
cat > "$TMP/secret-report.json" <<'JSON'
{
  "aborted": false,
  "tokens": 123,
  "secret": "ghp_abcdefghijklmnopqrstuvwxyz",
  "aggregate": {
    "pass_rate": 1.0,
    "avg_cost_usd": 1.0,
    "budget_exceeded_tasks": 0
  },
  "tasks": [
    {"output": "known-secret-123"}
  ]
}
JSON
expect_gate 0 "metrics-only gate output succeeds with extra report fields" "eval-gate: PASS" \
    "$TMP/secret-report.json" "$TMP/secret-report.json"
if ! grep -Fq "ghp_abcdefghijklmnopqrstuvwxyz" <<<"$LAST_OUTPUT" \
    && ! grep -Fq "known-secret-123" <<<"$LAST_OUTPUT" \
    && ! grep -Fq "secret" <<<"$LAST_OUTPUT"; then
    pass "gate output does not echo report contents or secrets"
else
    fail "gate output does not echo report contents or secrets (got: $LAST_OUTPUT)"
fi
if [ "$(printf '%s\n' "$LAST_OUTPUT" | wc -l)" -le 8 ]; then
    pass "gate output is bounded to summary lines"
else
    fail "gate output is bounded to summary lines (got: $LAST_OUTPUT)"
fi

# Jenkinsfile structure: dedicated non-docs-only stage runs the hermetic test and
# the fixed-fixture gate with explicit safe defaults and no build parameters.
JENKINS_STAGE="$(node - "$JENKINSFILE" "Eval Regression Gate" <<'NODE'
const fs = require('fs');
const text = fs.readFileSync(process.argv[2], 'utf8');
const name = process.argv[3];
const marker = `stage('${name}')`;
const start = text.indexOf(marker);
if (start < 0) process.exit(1);
let index = text.indexOf('{', start);
if (index < 0) process.exit(1);
let depth = 0;
let end = -1;
for (; index < text.length; index += 1) {
  if (text[index] === '{') depth += 1;
  else if (text[index] === '}') {
    depth -= 1;
    if (depth === 0) { end = index + 1; break; }
  }
}
if (end < 0) process.exit(1);
process.stdout.write(text.slice(start, end));
NODE
)"
if [ -n "$JENKINS_STAGE" ]; then
    pass "Jenkinsfile has an Eval Regression Gate stage"
else
    fail "Jenkinsfile has an Eval Regression Gate stage"
fi
for needle in \
    "when { expression { env.DOCS_ONLY != 'true' } }" \
    "nodejs('Node')" \
    "bash scripts/eval-gate.test.sh" \
    "EVAL_MAX_PASS_RATE_DROP=0.05 EVAL_MAX_COST_INCREASE=0.20 bash scripts/eval-gate.sh --baseline scripts/fixtures/eval-gate/baseline.json --candidate scripts/fixtures/eval-gate/candidate.json" \
    "set +x"; do
    if grep -Fq -- "$needle" <<<"$JENKINS_STAGE"; then
        pass "CI eval gate stage contains: $needle"
    else
        fail "CI eval gate stage contains: $needle"
    fi
done
if ! grep -Fq "params." <<<"$JENKINS_STAGE" \
    && ! grep -Fq '${' <<<"$JENKINS_STAGE"; then
    pass "CI eval gate stage uses no parameters or env interpolation"
else
    fail "CI eval gate stage uses no parameters or env interpolation"
fi

DOCS_LIST="$TMP/docs-files.txt"
printf '%s\n' \
    "planning/fg-172-eval-hardening/00_ARCHITECT_CHECKLIST.md" \
    "PENDING.txt" \
    "planning/HARNESS_ROADMAP.md" > "$DOCS_LIST"
if [ "$(bash "$SCRIPT_DIR/ci-docs-only.sh" "$DOCS_LIST")" = "docs" ]; then
    pass "docs-only fast path still classifies planning docs as docs"
else
    fail "docs-only fast path still classifies planning docs as docs"
fi
CODE_LIST="$TMP/code-files.txt"
printf '%s\n' "Jenkinsfile" "scripts/eval-gate.sh" > "$CODE_LIST"
if [ "$(bash "$SCRIPT_DIR/ci-docs-only.sh" "$CODE_LIST")" = "full" ]; then
    pass "CI and script changes still require the full pipeline"
else
    fail "CI and script changes still require the full pipeline"
fi

if [ "$FAIL" -gt 0 ]; then
    printf '%s test(s) failed, %s passed\n' "$FAIL" "$PASS" >&2
    exit 1
fi
printf '%s test(s) passed\n' "$PASS"
