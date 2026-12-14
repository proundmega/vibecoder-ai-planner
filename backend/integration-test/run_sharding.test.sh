#!/usr/bin/env bash
# bp-137 shell regression test for integration-test/run.sh modes.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# fake npx records its arguments and exits 0
mkdir -p "$TMP/bin"
cat > "$TMP/bin/npx" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$NPX_ARGS"
exit 0
FAKE
chmod +x "$TMP/bin/npx"

# Keep the pre-implementation red run hermetic: the old run.sh ignores the new
# flags and may take the full legacy path.
cat > "$TMP/bin/docker" <<'FAKE'
#!/usr/bin/env bash
exit 0
FAKE
chmod +x "$TMP/bin/docker"
cat > "$TMP/bin/curl" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$@" >> "$CURL_ARGS"
exit 0
FAKE
chmod +x "$TMP/bin/curl"

run_with_fake_npx() {
  PATH="$TMP/bin:$PATH" NPX_ARGS="$TMP/npx.args" \
    bash "$ROOT/integration-test/run.sh" "$@"
}

# FR3: --jest-shard 1/4 runs only Jest with --shard=1/4
: > "$TMP/npx.args"
run_with_fake_npx --jest-shard 1/4
grep -qx -- '--shard=1/4' "$TMP/npx.args"
grep -qx -- '--config' "$TMP/npx.args"
grep -qx -- 'jest.integration.config.js' "$TMP/npx.args"

# FR3/NFR7: parse-only checks for the legacy modes (no Docker/DB).
expect_parse() {
  local expected="$1"; shift
  local out
  out=$(PATH="$TMP/bin:$PATH" RUN_SH_TEST=1 bash "$ROOT/integration-test/run.sh" "$@" 2>&1)
  [ "$out" = "$expected" ] || {
    echo "FAIL: expected [$expected], got [$out]" >&2
    exit 1
  }
}
expect_parse 'MODE=full SKIP_START=true VERBOSE=false SHARD=' --only
expect_parse 'MODE=full SKIP_START=false VERBOSE=true SHARD=' --verbose
expect_parse 'MODE=full SKIP_START=true VERBOSE=true SHARD=' --only --verbose
expect_parse 'MODE=curl-only SKIP_START=true VERBOSE=false SHARD=' --curl-only
expect_parse 'MODE=jest-shard SKIP_START=true VERBOSE=false SHARD=1/4' --jest-shard 1/4

# FR3: unknown arguments exit exactly 2
set +e
PATH="$TMP/bin:$PATH" RUN_SH_TEST=1 bash "$ROOT/integration-test/run.sh" --bogus >/dev/null 2>&1
code=$?
set -e
[ "$code" -eq 2 ] || {
  echo "FAIL: unknown argument exit $code, expected 2" >&2
  exit 1
}

# FR3: invalid shard arguments exit exactly 2
for arg in 0/4 5/4 1/0 1 x/y; do
  set +e
  run_with_fake_npx --jest-shard "$arg" >/dev/null 2>&1
  code=$?
  set -e
  [ "$code" -eq 2 ] || {
    echo "FAIL: --jest-shard $arg exit $code, expected 2" >&2
    exit 1
  }
done

# FR3/NFR7: --only must keep the post-Jest curl phase. The fake curl returns no
# token, so the run stops at the seed/login step; reaching that login proves the
# dispatch did not exit after Jest.
: > "$TMP/curl.args"
set +e
PATH="$TMP/bin:$PATH" NPX_ARGS="$TMP/npx.args" CURL_ARGS="$TMP/curl.args" \
  bash "$ROOT/integration-test/run.sh" --only >/dev/null 2>&1
code=$?
set -e
grep -q -- '/api/auth/login' "$TMP/curl.args" || {
  echo "FAIL: --only did not reach the curl phase (exit $code)" >&2
  exit 1
}

echo "run_sharding.test.sh: PASS"
