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

if [ "$FAIL" -gt 0 ]; then
    printf '%s test(s) failed, %s passed\n' "$FAIL" "$PASS" >&2
    exit 1
fi
printf '%s test(s) passed\n' "$PASS"
