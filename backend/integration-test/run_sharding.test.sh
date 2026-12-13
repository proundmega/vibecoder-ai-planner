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
for tool in docker curl; do
  cat > "$TMP/bin/$tool" <<'FAKE'
#!/usr/bin/env bash
exit 0
FAKE
  chmod +x "$TMP/bin/$tool"
done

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

echo "run_sharding.test.sh: PASS"
