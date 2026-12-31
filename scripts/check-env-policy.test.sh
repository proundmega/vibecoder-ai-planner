#!/usr/bin/env bash
# Hermetic tests for fg-184 composition env-only policy (FR4, NFR2).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
POLICY="$SCRIPT_DIR/check-env-policy.js"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }

OUT="$TMP/last.out"
ERR="$TMP/last.err"
LAST_CODE=0
run_capture() {
  set +e
  "$@" >"$OUT" 2>"$ERR"
  LAST_CODE=$?
  set -e
}
assert_code() {
  local name="$1" expected="$2"
  if [ "$LAST_CODE" -eq "$expected" ]; then pass "$name"; else fail "$name (expected exit $expected, got $LAST_CODE; out: $(cat "$OUT" 2>/dev/null); err: $(cat "$ERR" 2>/dev/null))"; fi
}
assert_contains() {
  local name="$1" file="$2" needle="$3"
  if grep -Fq -- "$needle" "$file"; then pass "$name"; else fail "$name (missing: $needle; err: $(cat "$ERR" 2>/dev/null))"; fi
}
assert_not_contains() {
  local name="$1" file="$2" needle="$3"
  if grep -Fq -- "$needle" "$file"; then fail "$name (unexpected: $needle)"; else pass "$name"; fi
}
assert_ok() {
  local name="$1"; shift
  if "$@"; then pass "$name"; else fail "$name"; fi
}

if node --check "$POLICY"; then pass "check-env-policy.js syntax is valid"; else fail "check-env-policy.js syntax is valid"; fi

# Current repository satisfies the env-only policy.
run_capture node "$POLICY"
assert_code "FR4 current repository passes compose env policy" 0
assert_contains "FR4 current repo reports clean" "$OUT" "compose env policy: clean"

# Valid fixture: documented interpolation, commented docs, allowlisted fixed constants.
FIX="$TMP/fixture"
mkdir -p "$FIX/agent"
cat > "$FIX/.env.example" <<'ENV'
COMPOSE_PROJECT_NAME=vibecode
DOCUMENTED_FLAG=ok
# OPTIONAL_EXAMPLE=commented
ENV
cat > "$FIX/docker-compose.yml" <<'YAML'
services:
  api:
    environment:
      - DOCUMENTED_FLAG=${DOCUMENTED_FLAG:-ok}
      - OPTIONAL_EXAMPLE=${OPTIONAL_EXAMPLE:-}
      - PORT=3001
volumes:
  data:
    name: ${COMPOSE_PROJECT_NAME:-vibecode}_data
YAML
cat > "$FIX/agent/.env.example" <<'ENV'
BACKEND_URL=http://localhost:3001
ENV
cat > "$FIX/agent/docker-compose.yml" <<'YAML'
services:
  supervisor:
    environment:
      - BACKEND_URL=${BACKEND_URL:-http://api:3001}
      - SUPERVISOR_CONFIG=/config/agent.ini
YAML
cat > "$FIX/agent/docker-compose.sandbox.yml" <<'YAML'
services:
  supervisor:
    environment:
      - DOCKER_HOST=${DOCKER_HOST:-}
YAML
# Add DOCKER_HOST as a documented optional key for the sandbox fixture.
printf '# DOCKER_HOST=\n' >> "$FIX/agent/.env.example"

run_capture node "$POLICY" --root "$FIX"
assert_code "FR4 valid fixture passes policy" 0
assert_contains "FR4 valid fixture reports clean" "$OUT" "compose env policy: clean"

# Undocumented ${VAR} in production compose fails.
cp "$FIX/docker-compose.yml" "$FIX/docker-compose.yml.clean"
printf '      - UNDOCUMENTED_FLAG=${UNDOCUMENTED_FLAG:-x}\n' >> "$FIX/docker-compose.yml"
run_capture node "$POLICY" --root "$FIX"
assert_code "FR4 undocumented compose variable exits 1" 1
assert_contains "FR4 undocumented finding names variable" "$OUT" "UNDOCUMENTED_FLAG"
assert_contains "FR4 undocumented finding names compose file" "$OUT" "docker-compose.yml"
assert_contains "FR4 undocumented finding names matching env template" "$OUT" ".env.example"
mv "$FIX/docker-compose.yml.clean" "$FIX/docker-compose.yml"

# New hardcoded operator literal in compose fails without printing its value.
cp "$FIX/docker-compose.yml" "$FIX/docker-compose.yml.clean"
sed -i '/- PORT=3001/a\      - FEATURE_FLAG=super-secret-value' "$FIX/docker-compose.yml"
run_capture node "$POLICY" --root "$FIX"
assert_code "FR4 hardcoded env literal exits 1" 1
assert_contains "FR4 literal finding names service/key" "$OUT" "api.FEATURE_FLAG"
assert_contains "FR4 literal finding instructs env interpolation" "$OUT" "interpolate"
assert_not_contains "NFR2 literal finding does not echo literal value" "$OUT" "super-secret-value"
mv "$FIX/docker-compose.yml.clean" "$FIX/docker-compose.yml"

# Undocumented agent variable fails against agent/.env.example.
cp "$FIX/agent/docker-compose.yml" "$FIX/agent/docker-compose.yml.clean"
printf '      - NEW_AGENT_FLAG=${NEW_AGENT_FLAG:-1}\n' >> "$FIX/agent/docker-compose.yml"
run_capture node "$POLICY" --root "$FIX"
assert_code "NFR2 undocumented agent compose variable exits 1" 1
assert_contains "NFR2 agent finding names matching env template" "$OUT" "agent/.env.example"
assert_contains "NFR2 agent finding names variable" "$OUT" "NEW_AGENT_FLAG"
mv "$FIX/agent/docker-compose.yml.clean" "$FIX/agent/docker-compose.yml"

# New hardcoded agent literal also fails.
cp "$FIX/agent/docker-compose.yml" "$FIX/agent/docker-compose.yml.clean"
printf '      - AGENT_NEW_FLAG=on\n' >> "$FIX/agent/docker-compose.yml"
run_capture node "$POLICY" --root "$FIX"
assert_code "FR4 hardcoded agent literal exits 1" 1
assert_contains "FR4 agent literal names service/key" "$OUT" "supervisor.AGENT_NEW_FLAG"
mv "$FIX/agent/docker-compose.yml.clean" "$FIX/agent/docker-compose.yml"

# Malformed YAML fails closed with exit 2 and names the file.
BAD="$TMP/bad"
mkdir -p "$BAD/agent"
cp "$FIX/.env.example" "$BAD/.env.example"
cp "$FIX/agent/.env.example" "$BAD/agent/.env.example"
printf 'services:\n  api: [not valid\n' > "$BAD/docker-compose.yml"
cp "$FIX/agent/docker-compose.yml" "$BAD/agent/docker-compose.yml"
run_capture node "$POLICY" --root "$BAD"
assert_code "FR4 malformed compose exits 2" 2
assert_contains "FR4 malformed compose reports file" "$ERR" "docker-compose.yml"

# Local verification wiring includes tool tests, policy tests and policy check.
assert_ok "FR4 verify-local runs env migration tests" grep -Fq "scripts/env-migrate.test.sh" "$ROOT/scripts/verify-local.sh"
assert_ok "FR4 verify-local runs policy tests" grep -Fq "scripts/check-env-policy.test.sh" "$ROOT/scripts/verify-local.sh"
assert_ok "FR4 verify-local runs policy check" grep -Fq "node scripts/check-env-policy.js" "$ROOT/scripts/verify-local.sh"

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
