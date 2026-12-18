#!/usr/bin/env bash
# Hermetic tests for scripts/jenkins/refresh-projects.sh (fg-146 FR1-FR4/NFR1-NFR3).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$SCRIPT_DIR/refresh-projects.sh"
README="$SCRIPT_DIR/README.md"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }

if bash -n "$SCRIPT"; then pass "script syntax is valid"; else fail "script syntax is valid"; fi

mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'FAKE_GH'
#!/usr/bin/env bash
set -euo pipefail
[ "${1:-}" = "api" ] || exit 1
path="${2:-}"
case "$path" in
  repos/*/commits/*)
    rest="${path#repos/}"
    repo="${rest%%/commits/*}"
    slug="${repo//\//_}"
    file="$MOCK_GH_DIR/${slug}.base.sha"
    [ -f "$file" ] || exit 1
    cat "$file"
    ;;
  repos/*/pulls\?*)
    rest="${path#repos/}"
    repo="${rest%%/pulls\?*}"
    slug="${repo//\//_}"
    file="$MOCK_GH_DIR/${slug}.prs.tsv"
    [ -f "$file" ] && cat "$file"
    ;;
  *) exit 1 ;;
esac
FAKE_GH
chmod +x "$TMP/bin/gh"

cat > "$TMP/bin/curl" <<'FAKE_CURL'
#!/usr/bin/env bash
set -euo pipefail
out=""
write_fmt=""
method="GET"
jar_read=""
jar_write=""
url=""
config_seen=0
declare -a headers=() dataurls=() raw_args=("$@")
printf '%s\n' "$@" >> "$MOCK_DIR/argv.log"

while [ "$#" -gt 0 ]; do
  arg="$1"
  case "$arg" in
    --config|-K) config_seen=1; shift; [ "$#" -gt 0 ] && shift ;;
    -s|--silent|-S|--show-error|-g|--globoff|-f|--fail|-fsS) shift ;;
    --connect-timeout|--max-time) shift 2 ;;
    -o|--output) out="$2"; shift 2 ;;
    -w|--write-out) write_fmt="$2"; shift 2 ;;
    -X|--request) method="$2"; shift 2 ;;
    -H|--header) headers+=("$2"); shift 2 ;;
    -b|--cookie) jar_read="$2"; shift 2 ;;
    -c|--cookie-jar) jar_write="$2"; shift 2 ;;
    --data-urlencode) dataurls+=("$2"); shift 2 ;;
    -*) shift ;;
    *) url="$arg"; shift ;;
  esac
done

next_status() {
  local file="$MOCK_DIR/trigger.statuses"
  if [ -f "$file" ] && [ -s "$file" ]; then
    head -n 1 "$file"
    tail -n +2 "$file" > "${file}.next.$$"
    mv "${file}.next.$$" "$file"
  else
    printf '200'
  fi
}

emit_response() {
  local status="$1" body="$2"
  if [ -n "$out" ]; then
    printf '%s' "$body" > "$out"
  fi
  if [ -n "$write_fmt" ]; then
    printf '%s' "$status"
  fi
  if [ "$status" -ge 400 ] 2>/dev/null && [ -f "$MOCK_DIR/trigger.stderr" ]; then
    cat "$MOCK_DIR/trigger.stderr" >&2
  fi
}

case "$url" in
  */crumbIssuer/api/json)
    if [ -n "$jar_write" ]; then
      printf '# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\tJSESSIONID\tmock-session\n' > "$jar_write"
    fi
    emit_response "200" '{"crumb":"mock-crumb-value","crumbRequestField":"Jenkins-Crumb"}'
    ;;
  */api/json\?tree=*)
    if [ -f "$MOCK_DIR/builds.status" ]; then
      status="$(cat "$MOCK_DIR/builds.status")"
    else
      status="200"
    fi
    body='{"builds":[]}'
    [ -f "$MOCK_DIR/builds.json" ] && body="$(cat "$MOCK_DIR/builds.json")"
    emit_response "$status" "$body"
    ;;
  */buildWithParameters)
    status="$(next_status)"
    mkdir -p "$MOCK_DIR/triggers"
    count=$(find "$MOCK_DIR/triggers" -maxdepth 1 -type f | wc -l | tr -d ' ')
    n=$((count + 1))
    record="$MOCK_DIR/triggers/$n.txt"
    {
      printf 'method=%s\n' "$method"
      printf 'url=%s\n' "$url"
      printf 'config=%s\n' "$config_seen"
      for h in "${headers[@]}"; do
        case "$h" in
          Jenkins-Crumb:*) printf 'crumb=%s\n' "$h" ;;
          Content-Type:*) printf 'content_type=%s\n' "$h" ;;
        esac
      done
      session=0
      if [ -n "$jar_read" ] && [ -f "$jar_read" ] && grep -q JSESSIONID "$jar_read" 2>/dev/null; then
        session=1
      fi
      printf 'session_cookie=%s\n' "$session"
      printf 'cookie_jar=%s\n' "$jar_read"
      body=""
      for item in "${dataurls[@]}"; do
        key="${item%%=*}"
        val="${item#*=}"
        enc=$(jq -rn --arg v "$val" '$v|@uri')
        if [ -z "$body" ]; then body="${key}=${enc}"; else body="${body}&${key}=${enc}"; fi
      done
      printf 'body=%s\n' "$body"
      printf 'status=%s\n' "$status"
    } > "$record"
    if [ "$status" = "timeout" ] || [ "$status" = "000" ]; then
      [ -n "$write_fmt" ] && printf '000'
      exit 28
    fi
    emit_response "$status" '{"queued":true}'
    ;;
  *)
    emit_response "404" '{}'
    ;;
esac
FAKE_CURL
chmod +x "$TMP/bin/curl"

export PATH="$TMP/bin:$PATH"

setup_case() {
  CASE="$TMP/case-$RANDOM-$RANDOM"
  MOCK_DIR="$CASE/mock"
  MOCK_GH_DIR="$CASE/gh"
  STATE_DIR="$CASE/state"
  ENV_FILE="$CASE/jenkins.env"
  CONFIG="$CASE/projects.conf"
  OUT="$CASE/out.log"
  mkdir -p "$MOCK_DIR" "$MOCK_GH_DIR" "$STATE_DIR"
  mkdir -p "$MOCK_DIR/triggers"
  : > "$MOCK_DIR/argv.log"
  cat > "$ENV_FILE" <<'ENV'
JENKINS_URL=http://jenkins.mock/
JENKINS_USER=refresh-service
JENKINS_TOKEN=super-secret-jenkins-token-sentinel
ENV
  chmod 600 "$ENV_FILE"
  export MOCK_DIR MOCK_GH_DIR STATE_DIR
  export JENKINS_ENV_FILE="$ENV_FILE"
  export JENKINS_REFRESH_STATE_DIR="$STATE_DIR"
  export JENKINS_REFRESH_RETRY_BASE_MS=1
  export JENKINS_REFRESH_RETRY_MAX_MS=4
  export JENKINS_REFRESH_CONNECT_TIMEOUT_SECONDS=1
  export JENKINS_REFRESH_MAX_TIME_SECONDS=2
  unset JENKINS_REFRESH_LOG_FILE JENKINS_REFRESH_LOG_MAX_BYTES
  unset JENKINS_REFRESH_STATE_MAX_LINES JENKINS_REFRESH_MAX_PRS JENKINS_REFRESH_MAX_BUILDS
  unset JENKINS_TOKEN JENKINS_USER JENKINS_URL
}

set_fixture() {
  local repo="$1" base_sha="$2" prs="${3:-}"
  local slug="${repo//\//_}"
  printf '%s\n' "$base_sha" > "$MOCK_GH_DIR/${slug}.base.sha"
  printf '%s' "$prs" > "$MOCK_GH_DIR/${slug}.prs.tsv"
}

write_config() {
  local rows="$1"
  printf '%s\n' "$rows" > "$CONFIG"
}

run_refresh() {
  set +e
  "$SCRIPT" --config "$CONFIG" --env-file "$ENV_FILE" "$@" >"$OUT" 2>&1
  LAST_CODE=$?
  set -e
}

trigger_count() {
  find "$MOCK_DIR/triggers" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' '
}

trigger_files() {
  find "$MOCK_DIR/triggers" -maxdepth 1 -type f | sort
}

# ---------------------------------------------------------------------------
# FR1: multi-repo config, both repos processed, no secrets in argv/output
# ---------------------------------------------------------------------------
setup_case
SHA_A="$(printf 'a%.0s' $(seq 1 40))"
SHA_B="$(printf 'b%.0s' $(seq 1 40))"
SHA_C="$(printf 'c%.0s' $(seq 1 40))"
SHA_D="$(printf 'd%.0s' $(seq 1 40))"
set_fixture "acme/alpha" "$SHA_A" "$(printf '%s\tfeat/alpha-pr\tmain\thttps://github.com/acme/alpha/pull/1\n' "$SHA_B")"
set_fixture "acme/beta" "$SHA_C" "$(printf '%s\tfeat/beta-pr\tmaster\thttps://github.com/acme/beta/pull/2\n' "$SHA_D")"
printf '200\n200\n200\n200\n' > "$MOCK_DIR/trigger.statuses"
write_config "# comment
alpha|acme/alpha|alpha-job|main|TICKET_ID|job/alpha-job|CI_SMOKE_FAIL=false;EXTRA=value with space&more
beta|acme/beta|beta-job|master|-|job/folder/job/beta-job|"
run_refresh
ALL_TRIGGERS_AUTH=1
for f in $(trigger_files); do
  grep -Fxq "crumb=Jenkins-Crumb: mock-crumb-value" "$f" || ALL_TRIGGERS_AUTH=0
  grep -Fxq "session_cookie=1" "$f" || ALL_TRIGGERS_AUTH=0
done
DISTINCT_JARS=$(grep -h '^cookie_jar=' $(trigger_files) 2>/dev/null | sort -u | wc -l | tr -d ' ')
if [ "$LAST_CODE" -eq 0 ] && [ "$(trigger_count)" -eq 4 ] \
  && [ "$ALL_TRIGGERS_AUTH" -eq 1 ] && [ "$DISTINCT_JARS" -eq 2 ] \
  && grep -Fq "alpha: triggered Jenkins for $SHA_A" "$OUT" \
  && grep -Fq "alpha: triggered Jenkins for $SHA_B" "$OUT" \
  && grep -Fq "beta: triggered Jenkins for $SHA_C" "$OUT" \
  && grep -Fq "beta: triggered Jenkins for $SHA_D" "$OUT"; then
  pass "FR1 multi-repo config processes both repos with per-project crumb/session cookies"
else
  fail "FR1 multi-repo config processes both repos with per-project crumb/session cookies (exit $LAST_CODE, triggers $(trigger_count), distinct_jars $DISTINCT_JARS, auth $ALL_TRIGGERS_AUTH, out: $(cat "$OUT"))"
fi
if grep -Fq "super-secret-jenkins-token-sentinel" "$OUT" "$MOCK_DIR/argv.log" "$STATE_DIR"/*.state; then
  fail "NFR1 sentinel token absent from logs/argv/state"
else
  pass "NFR1 sentinel token absent from logs/argv/state"
fi
if [ "$(stat -c '%a' "$STATE_DIR/alpha.state")" = "600" ] \
  && grep -q '^config=1' "$(trigger_files | head -n1)" \
  && ! grep -q 'super-secret-jenkins-token-sentinel' "$(trigger_files | head -n1)"; then
  pass "NFR1 state is 0600 and auth is passed through curl config"
else
  fail "NFR1 state is 0600 and auth is passed through curl config"
fi
chmod 644 "$ENV_FILE"
run_refresh
if [ "$LAST_CODE" -eq 2 ] && grep -q "must be mode 0600 or 0400" "$OUT"; then
  pass "NFR1 rejects group/world-readable env file"
else
  fail "NFR1 rejects group/world-readable env file (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR2: existing build skip, 200 trigger once, 409 skip, second run no-op
# ---------------------------------------------------------------------------
setup_case
SHA_SEEN="$(printf '1%.0s' $(seq 1 40))"
SHA_PR1="$(printf '2%.0s' $(seq 1 40))"
SHA_PR2="$(printf '3%.0s' $(seq 1 40))"
set_fixture "acme/alpha" "$SHA_SEEN" \
  "$(printf '%s\tfeat/one\tmain\thttps://github.com/acme/alpha/pull/1\n%s\tfeat/two\tmain\thttps://github.com/acme/alpha/pull/2\n' "$SHA_PR1" "$SHA_PR2")"
cat > "$MOCK_DIR/builds.json" <<JSON
{"builds":[{"number":7,"actions":[{"parameters":[{"name":"GIT_SHA","value":"$SHA_SEEN"}]}]}]}
JSON
printf '200\n409\n' > "$MOCK_DIR/trigger.statuses"
write_config "alpha|acme/alpha|alpha-job|main|-|job/alpha-job|"
run_refresh
if [ "$LAST_CODE" -eq 0 ] && [ "$(trigger_count)" -eq 2 ] \
  && grep -q "^$SHA_PR1 " "$STATE_DIR/alpha.state" \
  && grep -q "^$SHA_PR2 " "$STATE_DIR/alpha.state" \
  && ! grep -q "^$SHA_SEEN " "$STATE_DIR/alpha.state" \
  && grep -Fq "skip $SHA_SEEN (Jenkins already has a build for this SHA)" "$OUT" \
  && grep -Fq "(409); skipping" "$OUT"; then
  pass "FR2 skips seen Jenkins build, triggers new SHA, records 409 skip"
else
  fail "FR2 skips seen Jenkins build, triggers new SHA, records 409 skip (exit $LAST_CODE, triggers $(trigger_count), out: $(cat "$OUT"))"
fi
run_refresh
if [ "$LAST_CODE" -eq 0 ] && [ "$(trigger_count)" -eq 2 ] \
  && grep -Fq "skip $SHA_PR1 (already in state)" "$OUT" \
  && grep -Fq "skip $SHA_PR2 (already in state)" "$OUT"; then
  pass "FR2 second run is a no-op for already triggered SHAs"
else
  fail "FR2 second run is a no-op (exit $LAST_CODE, triggers $(trigger_count), out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR3: overlap lock, retry/backoff, bounded state and rotated/redacted log
# ---------------------------------------------------------------------------
setup_case
set_fixture "acme/alpha" "$(printf 'a%.0s' $(seq 1 40))" ""
write_config "alpha|acme/alpha|alpha-job|main|-|job/alpha-job|"
mkdir -p "$STATE_DIR/locks"
flock "$STATE_DIR/locks/alpha.lock" sleep 5 &
HOLDER=$!
sleep 0.2
run_refresh
kill "$HOLDER" 2>/dev/null || true
wait "$HOLDER" 2>/dev/null || true
if [ "$LAST_CODE" -eq 0 ] && [ "$(trigger_count)" -eq 0 ] \
  && grep -Fq "lock held" "$OUT"; then
  pass "FR3 concurrent refresh skips when the per-project lock is held"
else
  fail "FR3 concurrent refresh skips when locked (exit $LAST_CODE, triggers $(trigger_count), out: $(cat "$OUT"))"
fi

setup_case
SHA_RETRY="$(printf '4%.0s' $(seq 1 40))"
set_fixture "acme/alpha" "$SHA_RETRY" ""
printf '503\ntimeout\n201\n' > "$MOCK_DIR/trigger.statuses"
write_config "alpha|acme/alpha|alpha-job|main|-|job/alpha-job|"
run_refresh
if [ "$LAST_CODE" -eq 0 ] && [ "$(trigger_count)" -eq 3 ] \
  && grep -Fq "retrying in 1ms" "$OUT" \
  && grep -Fq "retrying in 2ms" "$OUT" \
  && grep -q "^$SHA_RETRY " "$STATE_DIR/alpha.state"; then
  pass "FR3 retries 5xx/timeout with exponential backoff and records state once"
else
  fail "FR3 retries 5xx/timeout with exponential backoff (exit $LAST_CODE, triggers $(trigger_count), out: $(cat "$OUT"))"
fi

setup_case
SHA_STATE="$(printf '5%.0s' $(seq 1 40))"
set_fixture "acme/alpha" "$SHA_STATE" ""
printf '403\n' > "$MOCK_DIR/trigger.statuses"
printf 'server error super-secret-jenkins-token-sentinel https://ci-user:super-secret-jenkins-token-sentinel@jenkins.mock\n' > "$MOCK_DIR/trigger.stderr"
write_config "alpha|acme/alpha|alpha-job|main|-|job/alpha-job|"
export JENKINS_REFRESH_STATE_MAX_LINES=3
LOG_FILE="$CASE/refresh.log"
export JENKINS_REFRESH_LOG_FILE="$LOG_FILE"
export JENKINS_REFRESH_LOG_MAX_BYTES=1
{
  for i in $(seq 1 5); do printf '%040d %s\n' "$i" "$((i))"; done
} > "$STATE_DIR/alpha.state"
chmod 600 "$STATE_DIR/alpha.state"
run_refresh
LOG_LINES=$(wc -l < "$LOG_FILE" 2>/dev/null || echo 0)
if [ "$LAST_CODE" -eq 1 ] && [ "$(trigger_count)" -eq 1 ] \
  && [ "$(wc -l < "$STATE_DIR/alpha.state")" -eq 5 ] \
  && ! grep -q "^$SHA_STATE " "$STATE_DIR/alpha.state" \
  && [ -f "${LOG_FILE}.1" ] \
  && [ "$LOG_LINES" -le 3 ] \
  && ! grep -Fq "super-secret-jenkins-token-sentinel" "$OUT" "$LOG_FILE" "${LOG_FILE}.1" "$STATE_DIR/alpha.state" "$MOCK_DIR/argv.log" \
  && grep -Fq "[REDACTED]" "$OUT"; then
  pass "FR3 terminal 403 exits non-zero with rotated bounded redacted logs and no state update"
else
  fail "FR3 terminal 403 redaction/log bounds (exit $LAST_CODE, triggers $(trigger_count), log_lines $LOG_LINES, out: $(cat "$OUT"))"
fi
if [ ! -e "$STATE_DIR/alpha.state" ] || [ "$(stat -c '%a' "$STATE_DIR/alpha.state")" = "600" ]; then
  pass "FR3 state file permissions remain 0600"
else
  fail "FR3 state file permissions remain 0600"
fi

# Trim test on a successful trigger with pre-existing state.
setup_case
SHA_TRIM="$(printf '6%.0s' $(seq 1 40))"
set_fixture "acme/alpha" "$SHA_TRIM" ""
printf '200\n' > "$MOCK_DIR/trigger.statuses"
export JENKINS_REFRESH_STATE_MAX_LINES=3
write_config "alpha|acme/alpha|alpha-job|main|-|job/alpha-job|"
for i in $(seq 1 5); do printf '%040d %s\n' "$i" "$i"; done > "$STATE_DIR/alpha.state"
chmod 600 "$STATE_DIR/alpha.state"
run_refresh
if [ "$(wc -l < "$STATE_DIR/alpha.state")" -eq 3 ] \
  && grep -q "^$SHA_TRIM " "$STATE_DIR/alpha.state" \
  && [ "$(stat -c '%a' "$STATE_DIR/alpha.state")" = "600" ]; then
  pass "NFR3 state is trimmed to the configured bound and stays atomic/0600"
else
  fail "NFR3 state trimming (lines $(wc -l < "$STATE_DIR/alpha.state"))"
fi

# ---------------------------------------------------------------------------
# FR4/NFR1: encoded params, crumb/cookie, malicious ref rejected
# ---------------------------------------------------------------------------
setup_case
SHA_GOOD="$(printf '7%.0s' $(seq 1 40))"
SHA_EVIL="$(printf '8%.0s' $(seq 1 40))"
SHA_BASE4="$(printf '9%.0s' $(seq 1 40))"
EVIL_REF='feat/$(touch PWNED)'
set_fixture "acme/alpha" "$SHA_BASE4" \
  "$(printf '%s\tfeat/good-branch\tmain\thttps://github.com/acme/alpha/pull/7?x=1&y=2\n%s\t%s\tmain\thttps://github.com/acme/alpha/pull/8\n' "$SHA_GOOD" "$SHA_EVIL" "$EVIL_REF")"
printf '200\n200\n' > "$MOCK_DIR/trigger.statuses"
write_config "alpha|acme/alpha|alpha-job|main|TICKET_ID|job/alpha-job|CI_SMOKE_FAIL=false;NOTE=hello world&x=1"
run_refresh
FIRST="$(trigger_files | head -n1)"
SECOND="$(trigger_files | tail -n1)"
if [ "$LAST_CODE" -eq 0 ] && [ "$(trigger_count)" -eq 2 ] \
  && grep -Fxq "method=POST" "$FIRST" \
  && grep -Fxq "url=http://jenkins.mock/job/alpha-job/buildWithParameters" "$FIRST" \
  && grep -Fxq "crumb=Jenkins-Crumb: mock-crumb-value" "$FIRST" \
  && grep -Fxq "session_cookie=1" "$FIRST" \
  && grep -Fxq "body=TICKET_ID=&GIT_SHA=$SHA_BASE4&GIT_REF=main&BASE_BRANCH=main&PR_URL=&CI_SMOKE_FAIL=false&NOTE=hello%20world%26x%3D1" "$FIRST" \
  && grep -Fq "GIT_REF=feat%2Fgood-branch" "$SECOND" \
  && grep -Fq "PR_URL=https%3A%2F%2Fgithub.com%2Facme%2Falpha%2Fpull%2F7%3Fx%3D1%26y%3D2" "$SECOND" \
  && ! grep -Fq "$SHA_EVIL" "$MOCK_DIR/triggers/"* \
  && grep -Fq "invalid git ref" "$OUT" \
  && [ ! -e "$CASE/PWNED" ] && [ ! -e PWNED ]; then
  pass "FR4 sends crumb/session cookie and encoded params; malicious ref is rejected"
else
  fail "FR4 params/crumb/malicious ref (exit $LAST_CODE, triggers $(trigger_count), first: $(cat "$FIRST" 2>/dev/null), out: $(cat "$OUT"))"
fi

setup_case
set_fixture "acme/alpha" "$(printf 'a%.0s' $(seq 1 40))" ""
write_config "alpha|acme/alpha|alpha-job|main|-|job/alpha-job|"
run_refresh --dry-run
if [ "$LAST_CODE" -eq 0 ] && [ "$(trigger_count)" -eq 0 ] \
  && [ ! -e "$STATE_DIR/alpha.state" ] \
  && grep -Fq "dry-run would trigger" "$OUT"; then
  pass "FR1 dry-run keeps Jenkins untouched and state unchanged"
else
  fail "FR1 dry-run keeps Jenkins untouched (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

run_refresh --check
if [ "$LAST_CODE" -eq 0 ] && grep -Fq "check passed" "$OUT"; then
  pass "FR1 --check validates prerequisites and Jenkins crumb"
else
  fail "FR1 --check (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

if grep -Fqi "outbound-only" "$README" \
  && grep -Fqi "inbound" "$README" \
  && grep -Fqi "cron" "$README" \
  && grep -Fqi "systemd" "$README" \
  && grep -Fqi "Remove / rollback" "$README"; then
  pass "NFR2 runbook documents outbound polling, cron/systemd install and removal"
else
  fail "NFR2 runbook documentation check"
fi

if [ "$FAIL" -gt 0 ]; then
  printf '%s test(s) failed, %s passed\n' "$FAIL" "$PASS" >&2
  exit 1
fi
printf '%s test(s) passed\n' "$PASS"
