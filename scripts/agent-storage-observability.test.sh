#!/usr/bin/env bash
# Hermetic tests for fg-180 storage observability (FR4/NFR1/NFR2).
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
STORAGE="$ROOT/agent/scripts/host-storage.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
REPO="$TMP_DIR/repos"
PID_DIR="$TMP_DIR/pids"
TMP_ROOT="$TMP_DIR/tmp"
LOG_DIR="$TMP_DIR/containers"
mkdir -p "$REPO" "$PID_DIR" "$TMP_ROOT" "$LOG_DIR/c1" "$LOG_DIR/c2"
printf '%0.sa' $(seq 1 123) > "$LOG_DIR/c1/c1-json.log"
printf '%0.sb' $(seq 1 456) > "$LOG_DIR/c2/c2-json.log"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }
assert_json() {
    local file="$1" expr="$2" label="$3"
    if node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));if(!($expr))process.exit(1)" "$file"; then
        pass "$label"
    else
        fail "$label"
    fi
}

FAKE_BIN="$TMP_DIR/bin"
DOCKER_LOG="$TMP_DIR/docker.log"
mkdir -p "$FAKE_BIN"
cat >"$FAKE_BIN/docker" <<'EOS'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_DOCKER_LOG"
case "$1" in
  info) exit 0 ;;
  images)
    if [[ "$*" == *"dangling=true"* ]]; then printf 'dangling-1\ndangling-2\n'; else printf 'i1|1MB\ni2|512kB\ni3|2MB\n'; fi
    exit 0 ;;
  ps) printf 'c1|10MB (virtual 20MB)\nc2|0B\n'; exit 0 ;;
  image|rm|rmi) exit 0 ;;
esac
exit 0
EOS
chmod +x "$FAKE_BIN/docker"

run_inventory() {
    env PATH="$FAKE_BIN:$PATH" FAKE_DOCKER_LOG="$DOCKER_LOG" \
        AGENT_REPO_DIR="$REPO" SUPERVISOR_PID_DIR="$PID_DIR" \
        AGENT_TMPDIR="$TMP_ROOT" AGENT_DOCKER_LOG_DIR="$LOG_DIR" \
        AGENT_DOCKER_INVENTORY_MAX_ENTRIES="${MAX_ENTRIES:-500}" \
        AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS="${DOCKER_TIMEOUT:-5}" \
        bash "$STORAGE" --dry-run --inventory --json
}

if MAX_ENTRIES=500 run_inventory >"$TMP_DIR/inv.json" 2>"$TMP_DIR/inv.err"; then
    pass "inventory command succeeds"
else
    fail "inventory command succeeds: $(cat "$TMP_DIR/inv.err")"
fi
assert_json "$TMP_DIR/inv.json" 'j.inventory.dockerAvailable===true' "docker inventory is available"
assert_json "$TMP_DIR/inv.json" 'j.inventory.imageCount===3' "counts all images"
assert_json "$TMP_DIR/inv.json" 'j.inventory.imageBytes===1048576+524288+2097152' "sums image sizes"
assert_json "$TMP_DIR/inv.json" 'j.inventory.containerCount===2' "counts containers"
assert_json "$TMP_DIR/inv.json" 'j.inventory.containerBytes===10485760' "sums container sizes"
assert_json "$TMP_DIR/inv.json" 'j.inventory.logBytes===579' "sums container json logs"
assert_json "$TMP_DIR/inv.json" 'j.inventory.logsAvailable===true' "reports logs available"
assert_json "$TMP_DIR/inv.json" 'typeof j.freeBytes==="number" && j.freeBytes>=0' "reports host free bytes"
assert_json "$TMP_DIR/inv.json" 'typeof j.freeInodes==="number" && j.freeInodes>=0' "reports host free inodes"
if grep -q 'image prune\| rm \|rmi' "$DOCKER_LOG"; then
    fail "inventory never runs destructive Docker commands"
else
    pass "inventory never runs destructive Docker commands"
fi
grep -q '^info$' "$DOCKER_LOG" && pass "checks docker availability" || fail "checks docker availability"
grep -q '^images --no-trunc' "$DOCKER_LOG" && pass "runs bounded image listing" || fail "runs bounded image listing"
grep -q '^ps -a --no-trunc' "$DOCKER_LOG" && pass "runs bounded container listing" || fail "runs bounded container listing"

# Truncation at AGENT_DOCKER_INVENTORY_MAX_ENTRIES.
if MAX_ENTRIES=2 run_inventory >"$TMP_DIR/trunc.json" 2>/dev/null; then
    pass "bounded inventory succeeds"
else
    fail "bounded inventory succeeds"
fi
assert_json "$TMP_DIR/trunc.json" 'j.inventory.imageCount===2' "caps image count"
assert_json "$TMP_DIR/trunc.json" 'j.inventory.containerCount===2' "caps container count"
assert_json "$TMP_DIR/trunc.json" 'j.inventory.truncated===true' "flags truncation"
assert_json "$TMP_DIR/trunc.json" 'String(j.inventory.warning||"").includes("truncated")' "warns on truncation"

# Docker unavailable degrades to a warning with exit 0.
NO_DOCKER_BIN="$TMP_DIR/no-docker"
mkdir -p "$NO_DOCKER_BIN"
cat >"$NO_DOCKER_BIN/docker" <<'EOS'
#!/usr/bin/env bash
exit 1
EOS
chmod +x "$NO_DOCKER_BIN/docker"
if env PATH="$NO_DOCKER_BIN:/usr/bin:/bin" AGENT_REPO_DIR="$REPO" \
    SUPERVISOR_PID_DIR="$PID_DIR" AGENT_TMPDIR="$TMP_ROOT" \
    AGENT_DOCKER_LOG_DIR="$LOG_DIR" \
    bash "$STORAGE" --dry-run --inventory --json >"$TMP_DIR/unavailable.json" 2>/dev/null; then
    pass "unavailable docker still succeeds"
else
    fail "unavailable docker still succeeds"
fi
assert_json "$TMP_DIR/unavailable.json" 'j.inventory.dockerAvailable===false' "marks docker unavailable"
assert_json "$TMP_DIR/unavailable.json" 'String(j.inventory.warning||"").includes("docker unavailable")' "warns when docker unavailable"
assert_json "$TMP_DIR/unavailable.json" 'j.inventory.imageCount===0 && j.inventory.containerCount===0' "does not fabricate counts"

# Timeout bounds the command and degrades gracefully.
TIMEOUT_BIN="$TMP_DIR/timeout-docker"
mkdir -p "$TIMEOUT_BIN"
cat >"$TIMEOUT_BIN/docker" <<'EOS'
#!/usr/bin/env bash
sleep 10
EOS
chmod +x "$TIMEOUT_BIN/docker"
started=$(date +%s)
if env PATH="$TIMEOUT_BIN:/usr/bin:/bin" AGENT_REPO_DIR="$REPO" \
    SUPERVISOR_PID_DIR="$PID_DIR" AGENT_TMPDIR="$TMP_ROOT" \
    AGENT_DOCKER_LOG_DIR="$LOG_DIR" AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS=1 \
    bash "$STORAGE" --dry-run --inventory --json >"$TMP_DIR/timeout.json" 2>/dev/null; then
    pass "docker timeout still succeeds"
else
    fail "docker timeout still succeeds"
fi
elapsed=$(( $(date +%s) - started ))
if (( elapsed <= 4 )); then pass "docker timeout is bounded (${elapsed}s)"; else fail "docker timeout is bounded (${elapsed}s)"; fi
assert_json "$TMP_DIR/timeout.json" 'j.inventory.dockerAvailable===false' "marks timed out docker unavailable"

# NFR2: docs/env/Compose wiring for the new event fields and inventory command.
for needle in storage.inventory storage.sample_failed freeBytes freeInodes counters --inventory AGENT_DOCKER_INVENTORY_ENABLED; do
    grep -q -- "$needle" "$ROOT/agent/README.md" && pass "README documents $needle" || fail "README documents $needle"
done
for needle in AGENT_DOCKER_INVENTORY_ENABLED AGENT_DOCKER_INVENTORY_INTERVAL_SECONDS AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS AGENT_DOCKER_INVENTORY_MAX_ENTRIES AGENT_DOCKER_LOG_DIR; do
    grep -q -- "$needle" "$ROOT/agent/.env.example" && pass ".env.example documents $needle" || fail ".env.example documents $needle"
    grep -q -- "$needle" "$ROOT/agent/docker-compose.yml" && pass "docker-compose.yml forwards $needle" || fail "docker-compose.yml forwards $needle"
    grep -q -- "$needle" "$ROOT/agent/docker-compose.remote.yml.example" && pass "remote compose forwards $needle" || fail "remote compose forwards $needle"
done

if [[ "$FAIL" -ne 0 ]]; then
    printf '\n%d passed, %d failed\n' "$PASS" "$FAIL" >&2
    exit 1
fi
printf '\n%d passed, 0 failed\n' "$PASS"
