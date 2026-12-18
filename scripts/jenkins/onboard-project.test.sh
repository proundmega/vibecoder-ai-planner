#!/usr/bin/env bash
# Hermetic tests for scripts/jenkins/onboard-project.sh and Jenkinsfile.example
# (fg-147 FR1-FR4/NFR1-NFR3).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$SCRIPT_DIR/onboard-project.sh"
TEMPLATE="$SCRIPT_DIR/Jenkinsfile.example"
README="$SCRIPT_DIR/README.md"
RUNBOOK="$(cd "$SCRIPT_DIR/../.." && pwd)/planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }

if bash -n "$SCRIPT"; then pass "script syntax is valid"; else fail "script syntax is valid"; fi

mkdir -p "$TMP/bin"
cat > "$TMP/bin/curl" <<'FAKE_CURL'
#!/usr/bin/env bash
set -euo pipefail
: "${MOCK_DIR:?}"
mkdir -p "$MOCK_DIR/calls" "$MOCK_DIR/uploads"
printf '%s\n' "$@" >> "$MOCK_DIR/argv.log"

out="" write_fmt="" headers_out="" method="GET"
jar_read="" jar_write="" data_binary="" url="" config_seen=0
declare -a headers=() dataurls=()
while [ "$#" -gt 0 ]; do
  arg="$1"
  case "$arg" in
    --config|-K) config_seen=1; shift; [ "$#" -gt 0 ] && shift ;;
    -s|--silent|-S|--show-error|-g|--globoff|-f|--fail|-sS|-fsS|-gsS) shift ;;
    --connect-timeout|--max-time) shift 2 ;;
    -o|--output) out="$2"; shift 2 ;;
    -D|--dump-header) headers_out="$2"; shift 2 ;;
    -w|--write-out) write_fmt="$2"; shift 2 ;;
    -X|--request) method="$2"; shift 2 ;;
    -H|--header) headers+=("$2"); shift 2 ;;
    -b|--cookie) jar_read="$2"; shift 2 ;;
    -c|--cookie-jar) jar_write="$2"; shift 2 ;;
    --data-binary) data_binary="$2"; shift 2 ;;
    --data-urlencode) dataurls+=("$2"); shift 2 ;;
    -*) shift ;;
    *) url="$arg"; shift ;;
  esac
done

upload_path=""
if [ -n "$data_binary" ]; then
  if [ "${data_binary#@}" != "$data_binary" ]; then
    upload_path="${data_binary#@}"
  else
    upload_path="$MOCK_DIR/upload-inline.tmp"
    printf '%s' "$data_binary" > "$upload_path"
  fi
fi

count=$(find "$MOCK_DIR/calls" -maxdepth 1 -type f | wc -l | tr -d ' ')
n=$((count + 1))
record="$MOCK_DIR/calls/$n.txt"
crumb_header=""
for h in "${headers[@]}"; do
  case "$h" in
    Jenkins-Crumb:*) crumb_header="$h" ;;
  esac
done
session=0
if [ -n "$jar_read" ] && [ -f "$jar_read" ] && grep -q JSESSIONID "$jar_read" 2>/dev/null; then
  session=1
fi
body=""
for item in "${dataurls[@]}"; do
  key="${item%%=*}"
  val="${item#*=}"
  enc=$(jq -rn --arg v "$val" '$v|@uri')
  if [ -z "$body" ]; then body="${key}=${enc}"; else body="${body}&${key}=${enc}"; fi
done
{
  printf 'method=%s\n' "$method"
  printf 'url=%s\n' "$url"
  printf 'config=%s\n' "$config_seen"
  printf 'crumb=%s\n' "$crumb_header"
  printf 'session_cookie=%s\n' "$session"
  printf 'body=%s\n' "$body"
  if [ -n "$upload_path" ] && [ -f "$upload_path" ]; then
    cp "$upload_path" "$MOCK_DIR/uploads/$n.xml"
    printf 'upload=%s\n' "$MOCK_DIR/uploads/$n.xml"
  fi
} > "$record"

respond_text() {
  local status="$1" text="$2" extra="${3:-}"
  if [ -n "$out" ]; then printf '%s' "$text" > "$out"; fi
  if [ -n "$write_fmt" ]; then printf '%s' "$status"; fi
  if [ -n "$headers_out" ]; then
    {
      printf 'HTTP/1.1 %s Mock\r\n' "$status"
      [ -n "$extra" ] && printf '%s\r\n' "$extra"
      printf '\r\n'
    } > "$headers_out"
  fi
  case "$status" in
    4??|5??) [ -f "$MOCK_DIR/error.stderr" ] && cat "$MOCK_DIR/error.stderr" >&2 ;;
  esac
}

respond_file() {
  local status="$1" file="$2" extra="${3:-}"
  if [ -n "$out" ]; then cat "$file" > "$out"; fi
  if [ -n "$write_fmt" ]; then printf '%s' "$status"; fi
  if [ -n "$headers_out" ]; then
    {
      printf 'HTTP/1.1 %s Mock\r\n' "$status"
      [ -n "$extra" ] && printf '%s\r\n' "$extra"
      printf '\r\n'
    } > "$headers_out"
  fi
  case "$status" in
    4??|5??) [ -f "$MOCK_DIR/error.stderr" ] && cat "$MOCK_DIR/error.stderr" >&2 ;;
  esac
}

status_from() {
  local file="$MOCK_DIR/$1"
  if [ -f "$file" ]; then cat "$file" | tr -d '[:space:]'; else printf '%s' "$2"; fi
}

if [[ "$url" =~ /crumbIssuer/api/json$ ]]; then
  if [ -n "$jar_write" ]; then
    printf '# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\tJSESSIONID\tmock-session\n' > "$jar_write"
  fi
  respond_text 200 '{"crumb":"mock-crumb","crumbRequestField":"Jenkins-Crumb"}'
  exit 0
fi

if [[ "$url" =~ /job/[^/]+/api/json\?tree=property ]]; then
  if [ -f "$MOCK_DIR/params.json" ]; then
    respond_file 200 "$MOCK_DIR/params.json"
  else
    respond_text 200 '{"property":[{"parameterDefinitions":[]}]}'
  fi
  exit 0
fi

if [[ "$url" =~ /job/[^/]+/[0-9]+/api/json$ ]]; then
  status=$(status_from buildstatus.status 200)
  if [ -f "$MOCK_DIR/build.json" ]; then
    respond_file "$status" "$MOCK_DIR/build.json"
  else
    respond_text "$status" '{"number":7,"building":false,"result":"SUCCESS"}'
  fi
  exit 0
fi

if [[ "$url" =~ /job/[^/]+/api/json$ ]]; then
  job="${url#*/job/}"; job="${job%%/*}"
  if [ -f "$MOCK_DIR/job.xml" ]; then
    respond_text 200 "{\"name\":\"$job\"}"
  else
    respond_text 404 '{}'
  fi
  exit 0
fi

if [[ "$url" =~ /queue/item/[0-9]+/api/json$ ]]; then
  status=$(status_from queue.status 200)
  if [ -f "$MOCK_DIR/queue.json" ]; then
    respond_file "$status" "$MOCK_DIR/queue.json"
  else
    respond_text "$status" '{"executable":{"number":7,"url":"http://jenkins.mock/job/alpha-ci/7/"}}'
  fi
  exit 0
fi

if [[ "$url" =~ /job/[^/]+/config.xml$ ]]; then
  if [ "$method" = "GET" ]; then
    if [ -f "$MOCK_DIR/job.xml" ]; then
      respond_file 200 "$MOCK_DIR/job.xml"
    else
      respond_text 404 '{}'
    fi
  else
    status=$(status_from config.status 200)
    if [ "$status" = "200" ] || [ "$status" = "201" ] || [ "$status" = "302" ]; then
      [ -n "$upload_path" ] && [ -f "$upload_path" ] && cp "$upload_path" "$MOCK_DIR/job.xml"
    fi
    respond_text "$status" '{"ok":true}'
  fi
  exit 0
fi

if [[ "$url" =~ /createItem\?name=([^&]+) ]]; then
  status=$(status_from create.status 200)
  if [ "$method" = "POST" ]; then
    if [ "$status" = "200" ] || [ "$status" = "201" ] || [ "$status" = "302" ]; then
      [ -n "$upload_path" ] && [ -f "$upload_path" ] && cp "$upload_path" "$MOCK_DIR/job.xml"
    fi
  fi
  respond_text "$status" '{"ok":true}'
  exit 0
fi

if [[ "$url" =~ /job/[^/]+/doDelete$ ]]; then
  status=$(status_from delete.status 200)
  if [ "$status" = "200" ] || [ "$status" = "204" ] || [ "$status" = "302" ]; then
    rm -f "$MOCK_DIR/job.xml"
  fi
  respond_text "$status" ''
  exit 0
fi

if [[ "$url" =~ /job/[^/]+/buildWithParameters$ ]]; then
  status=$(status_from build.status 201)
  queue_id="${MOCK_QUEUE_ID:-42}"
  extra=""
  if [ "$status" = "200" ] || [ "$status" = "201" ] || [ "$status" = "302" ]; then
    extra="Location: http://jenkins.mock/queue/item/$queue_id/"
  fi
  respond_text "$status" '{"queued":true}' "$extra"
  exit 0
fi

respond_text 404 '{}'
FAKE_CURL
chmod +x "$TMP/bin/curl"
export PATH="$TMP/bin:$PATH"

standard_params() {
  cat > "$MOCK_DIR/params.json" <<'JSON'
{"property":[{"parameterDefinitions":[
  {"name":"TICKET_ID"},{"name":"GIT_SHA"},{"name":"GIT_REF"},
  {"name":"BASE_BRANCH"},{"name":"PR_URL"},{"name":"VERIFY_COMMAND"},
  {"name":"CI_SMOKE_FAIL"}
]}]}
JSON
}

setup_case() {
  CASE="$TMP/case-$RANDOM-$RANDOM"
  MOCK_DIR="$CASE/mock"
  BACKUP_DIR="$CASE/backups"
  ENV_FILE="$CASE/jenkins.env"
  OUT="$CASE/out.log"
  SHA="$(printf 'a%.0s' $(seq 1 40))"
  mkdir -p "$MOCK_DIR" "$BACKUP_DIR"
  : > "$MOCK_DIR/argv.log"
  cat > "$ENV_FILE" <<'ENV'
JENKINS_URL=http://jenkins.mock/
JENKINS_USER=onboard-service
JENKINS_TOKEN=super-secret-jenkins-token-sentinel
ENV
  chmod 600 "$ENV_FILE"
  export MOCK_DIR JENKINS_ENV_FILE="$ENV_FILE" JENKINS_ONBOARD_BACKUP_DIR="$BACKUP_DIR"
  export JENKINS_ONBOARD_POLL_MS=1
  export JENKINS_ONBOARD_BUILD_TIMEOUT_SECONDS=5
  export JENKINS_ONBOARD_CONNECT_TIMEOUT_SECONDS=1
  export JENKINS_ONBOARD_MAX_TIME_SECONDS=2
  unset JENKINS_URL JENKINS_USER JENKINS_TOKEN
  standard_params
}

run_onboard() {
  set +e
  "$SCRIPT" \
    --repo-url "https://github.com/acme/repo.git" \
    --job "alpha-ci" \
    --branch "main" \
    --credentials-id "cred-1" \
    --jenkinsfile-path "Jenkinsfile" \
    --verify-command "node --check script.js" \
    --validation-sha "$SHA" \
    "$@" >"$OUT" 2>&1
  LAST_CODE=$?
  set -e
}

call_files() { find "$MOCK_DIR/calls" -maxdepth 1 -type f | sort; }
call_count() {
  local pattern="$1" count=0 file
  for file in $(call_files); do
    if grep -Fq "url=$pattern" "$file" 2>/dev/null; then count=$((count + 1)); fi
  done
  printf '%s' "$count"
}
call_method_count() {
  local method="$1" pattern="$2" count=0 file
  for file in $(call_files); do
    if grep -Fxq "method=$method" "$file" 2>/dev/null \
      && grep -Fq "$pattern" "$file" 2>/dev/null; then
      count=$((count + 1))
    fi
  done
  printf '%s' "$count"
}
all_calls_count() { find "$MOCK_DIR/calls" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' '; }
backup_count() { find "$BACKUP_DIR" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' '; }

# ---------------------------------------------------------------------------
# FR1: Jenkinsfile template and runbook/docs
# ---------------------------------------------------------------------------
OPEN_BRACES=$(tr -cd '{' < "$TEMPLATE" | wc -c | tr -d ' ')
CLOSE_BRACES=$(tr -cd '}' < "$TEMPLATE" | wc -c | tr -d ' ')
if grep -Fq "pipeline {" "$TEMPLATE" \
  && grep -Fq "string(name: 'TICKET_ID'" "$TEMPLATE" \
  && grep -Fq "string(name: 'GIT_SHA'" "$TEMPLATE" \
  && grep -Fq "string(name: 'GIT_REF'" "$TEMPLATE" \
  && grep -Fq "string(name: 'BASE_BRANCH'" "$TEMPLATE" \
  && grep -Fq "string(name: 'PR_URL'" "$TEMPLATE" \
  && grep -Fq "booleanParam(name: 'CI_SMOKE_FAIL'" "$TEMPLATE" \
  && grep -Fq "timeout(time: 15, unit: 'MINUTES')" "$TEMPLATE" \
  && grep -Fq "checkout scm" "$TEMPLATE" \
  && grep -Fq 'git checkout --detach "$GIT_SHA"' "$TEMPLATE" \
  && grep -Fq "node --check script.js" "$TEMPLATE" \
  && grep -Fq "CI_SMOKE_FAIL requested" "$TEMPLATE" \
  && [ "$OPEN_BRACES" -eq "$CLOSE_BRACES" ]; then
  pass "FR1 Jenkinsfile template has five params, exact-SHA checkout, timeout, verify hook and failure toggle"
else
  fail "FR1 Jenkinsfile template checks (braces $OPEN_BRACES/$CLOSE_BRACES)"
fi

# ---------------------------------------------------------------------------
# FR2/NFR4: dry-run and create
# ---------------------------------------------------------------------------
setup_case
run_onboard --dry-run
if [ "$LAST_CODE" -eq 0 ] && [ "$(all_calls_count)" -eq 1 ] \
  && [ "$(call_method_count POST "/createItem")" -eq 0 ] \
  && [ "$(call_method_count POST "/config.xml")" -eq 0 ] \
  && [ "$(call_method_count POST "/doDelete")" -eq 0 ] \
  && [ "$(call_method_count POST "/buildWithParameters")" -eq 0 ] \
  && [ ! -e "$MOCK_DIR/job.xml" ] && [ "$(backup_count)" -eq 0 ] \
  && grep -Fq "dry-run: would create Pipeline job alpha-ci" "$OUT"; then
  pass "FR2 dry-run plans creation without mutating Jenkins or writing backups"
else
  fail "FR2 dry-run (exit $LAST_CODE, calls $(all_calls_count), out: $(cat "$OUT"))"
fi

setup_case
run_onboard
CREATE_CALL="$(grep -RFl "url=http://jenkins.mock/createItem?name=alpha-ci" "$MOCK_DIR/calls" | head -n1)"
BUILD_CALL="$(grep -RFl "url=http://jenkins.mock/job/alpha-ci/buildWithParameters" "$MOCK_DIR/calls" | head -n1)"
if [ "$LAST_CODE" -eq 0 ] \
  && [ -f "$MOCK_DIR/job.xml" ] \
  && grep -Fq "<flow-definition" "$MOCK_DIR/job.xml" \
  && grep -Fq "<url>https://github.com/acme/repo.git</url>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<credentialsId>cred-1</credentialsId>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<name>*/main</name>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<scriptPath>Jenkinsfile</scriptPath>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<name>TICKET_ID</name>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<name>GIT_SHA</name>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<name>GIT_REF</name>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<name>BASE_BRANCH</name>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<name>PR_URL</name>" "$MOCK_DIR/job.xml" \
  && grep -Fxq "crumb=Jenkins-Crumb: mock-crumb" "$CREATE_CALL" \
  && grep -Fxq "session_cookie=1" "$CREATE_CALL" \
  && grep -Fxq "config=1" "$CREATE_CALL" \
  && grep -Fxq "crumb=Jenkins-Crumb: mock-crumb" "$BUILD_CALL" \
  && grep -Fxq "session_cookie=1" "$BUILD_CALL" \
  && grep -Fq "GIT_SHA=$SHA" "$BUILD_CALL" \
  && grep -Fq "GIT_REF=main" "$BUILD_CALL" \
  && grep -Fq "BASE_BRANCH=main" "$BUILD_CALL" \
  && grep -Fq "CI_SMOKE_FAIL=false" "$BUILD_CALL" \
  && grep -Fq "VERIFY_COMMAND=node%20--check%20script.js" "$BUILD_CALL" \
  && grep -Fq "validation build #7 succeeded for $SHA" "$OUT"; then
  pass "FR2/FR4 create job verifies parameters and outbound validation build SUCCESS for exact SHA"
else
  fail "FR2/FR4 create (exit $LAST_CODE, out: $(cat "$OUT"))"
fi
if ! grep -RFq "super-secret-jenkins-token-sentinel" "$OUT" "$MOCK_DIR/argv.log" "$MOCK_DIR/job.xml" "$BACKUP_DIR"; then
  pass "NFR1 sentinel token absent from logs/argv/job XML/backups"
else
  fail "NFR1 sentinel token leaked"
fi

# ---------------------------------------------------------------------------
# FR2/NFR2: update + backup + idempotent rerun
# ---------------------------------------------------------------------------
setup_case
run_onboard
if [ "$LAST_CODE" -ne 0 ]; then fail "update prerequisite create failed: $(cat "$OUT")"; fi
run_onboard --branch release --credentials-id cred-2 --verify-command "bash scripts/verify-local.sh --quick"
BACKUP_FILE="$(find "$BACKUP_DIR" -maxdepth 1 -type f | head -n1)"
if [ "$LAST_CODE" -eq 0 ] && [ "$(backup_count)" -eq 1 ] && [ -n "$BACKUP_FILE" ] \
  && [ "$(stat -c '%a' "$BACKUP_FILE")" = "600" ] \
  && grep -Fq "<name>*/main</name>" "$BACKUP_FILE" \
  && grep -Fq "<credentialsId>cred-1</credentialsId>" "$BACKUP_FILE" \
  && grep -Fq "<name>*/release</name>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<credentialsId>cred-2</credentialsId>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<defaultValue>bash scripts/verify-local.sh --quick</defaultValue>" "$MOCK_DIR/job.xml" \
  && [ "$(call_method_count POST "/job/alpha-ci/config.xml")" -eq 1 ] \
  && [ "$(call_method_count POST "/createItem")" -eq 1 ] \
  && [ "$(call_method_count POST "/doDelete")" -eq 0 ] \
  && ! grep -RFq "super-secret-jenkins-token-sentinel" "$BACKUP_FILE" "$OUT" "$MOCK_DIR/job.xml"; then
  pass "FR2 update backs up old config before config.xml write and converges to new values"
else
  fail "FR2 update/backup (exit $LAST_CODE, backups $(backup_count), out: $(cat "$OUT"))"
fi
run_onboard --branch release --credentials-id cred-2 --verify-command "bash scripts/verify-local.sh --quick"
if [ "$LAST_CODE" -eq 0 ] && [ "$(backup_count)" -eq 1 ] \
  && [ "$(call_method_count POST "/job/alpha-ci/config.xml")" -eq 1 ] \
  && [ "$(call_method_count POST "/createItem")" -eq 1 ] \
  && grep -Fq "job config is already up to date" "$OUT"; then
  pass "FR2 repeated onboarding is idempotent (no extra backup/update/create)"
else
  fail "FR2 idempotent rerun (exit $LAST_CODE, backups $(backup_count), out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR2/NFR2: non-Pipeline job requires --force-recreate
# ---------------------------------------------------------------------------
setup_case
printf '<project><builders/></project>\n' > "$MOCK_DIR/job.xml"
run_onboard
if [ "$LAST_CODE" -eq 1 ] \
  && grep -Fq "is not a Pipeline job" "$OUT" \
  && grep -Fq -- "--force-recreate" "$OUT" \
  && [ "$(backup_count)" -eq 1 ] \
  && [ "$(call_method_count POST "/doDelete")" -eq 0 ] \
  && [ "$(call_method_count POST "/createItem")" -eq 0 ] \
  && [ "$(call_method_count POST "/buildWithParameters")" -eq 0 ]; then
  pass "NFR2 existing non-Pipeline job is backed up and refused without --force-recreate"
else
  fail "NFR2 non-Pipeline refusal (exit $LAST_CODE, out: $(cat "$OUT"))"
fi
run_onboard --force-recreate
if [ "$LAST_CODE" -eq 0 ] && [ "$(backup_count)" -eq 2 ] \
  && grep -Fq "<project>" "$(find "$BACKUP_DIR" -maxdepth 1 -type f | head -n1)" \
  && [ "$(call_method_count POST "/doDelete")" -eq 1 ] \
  && [ "$(call_method_count POST "/createItem")" -eq 1 ] \
  && grep -Fq "<flow-definition" "$MOCK_DIR/job.xml" \
  && grep -Fq "validation build #7 succeeded" "$OUT"; then
  pass "FR2/NFR2 --force-recreate backs up old job, deletes and recreates Pipeline job"
else
  fail "NFR2 force-recreate (exit $LAST_CODE, backups $(backup_count), out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# NFR2/NFR3: validation failure after update restores backup
# ---------------------------------------------------------------------------
setup_case
run_onboard
if [ "$LAST_CODE" -ne 0 ]; then fail "restore prerequisite create failed"; fi
cat > "$MOCK_DIR/params.json" <<'JSON'
{"property":[{"parameterDefinitions":[
  {"name":"TICKET_ID"},{"name":"GIT_REF"},{"name":"BASE_BRANCH"},{"name":"PR_URL"}
]}]}
JSON
run_onboard --branch release --credentials-id cred-2
if [ "$LAST_CODE" -eq 1 ] \
  && grep -Fq "missing required CI parameter GIT_SHA" "$OUT" \
  && grep -Fq "restoring backup" "$OUT" \
  && grep -Fq "restored previous job config from backup" "$OUT" \
  && [ "$(backup_count)" -eq 1 ] \
  && grep -Fq "<name>*/main</name>" "$MOCK_DIR/job.xml" \
  && grep -Fq "<credentialsId>cred-1</credentialsId>" "$MOCK_DIR/job.xml"; then
  pass "NFR2/NFR3 failed update validation restores the pre-update backup"
else
  fail "NFR2/NFR3 update rollback (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR2: missing parameter on create fails closed before validation build
# ---------------------------------------------------------------------------
setup_case
cat > "$MOCK_DIR/params.json" <<'JSON'
{"property":[{"parameterDefinitions":[
  {"name":"TICKET_ID"},{"name":"GIT_SHA"},{"name":"GIT_REF"},{"name":"BASE_BRANCH"}
]}]}
JSON
run_onboard
if [ "$LAST_CODE" -eq 1 ] \
  && grep -Fq "missing required CI parameter PR_URL" "$OUT" \
  && [ "$(call_method_count POST "/createItem")" -eq 1 ] \
  && [ "$(call_method_count POST "/buildWithParameters")" -eq 0 ]; then
  pass "FR2 missing required parameter fails closed before validation build"
else
  fail "FR2 missing parameter create (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR2: missing required inputs / missing env file fail closed
# ---------------------------------------------------------------------------
setup_case
set +e
"$SCRIPT" \
  --repo-url "https://github.com/acme/repo.git" \
  --job "alpha-ci" \
  --branch "main" \
  --jenkinsfile-path "Jenkinsfile" \
  --verify-command "node --check script.js" \
  --validation-sha "$SHA" \
  --env-file "$CASE/missing.env" >"$OUT" 2>&1
MISSING_ENV_CODE=$?
set -e
if [ "$MISSING_ENV_CODE" -eq 2 ] && grep -Fq "Jenkins env file not found" "$OUT"; then
  pass "FR2 missing Jenkins env file fails closed with usage error"
else
  fail "FR2 missing env file (exit $MISSING_ENV_CODE, out: $(cat "$OUT"))"
fi

setup_case
set +e
"$SCRIPT" \
  --repo-url "https://github.com/acme/repo.git" \
  --job "alpha-ci" \
  --branch "main" \
  --jenkinsfile-path "Jenkinsfile" \
  --verify-command "node --check script.js" \
  --validation-sha "$SHA" >"$OUT" 2>&1
MISSING_CRED_CODE=$?
set -e
if [ "$MISSING_CRED_CODE" -eq 2 ] && grep -Fq -- "--credentials-id is required" "$OUT" \
  && [ "$(all_calls_count)" -eq 0 ]; then
  pass "FR2 missing credentials id fails before contacting Jenkins"
else
  fail "FR2 missing credentials id (exit $MISSING_CRED_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR2/NFR3: dry-run on existing job plans update without mutation/backup
# ---------------------------------------------------------------------------
setup_case
CP_XML="$CASE/existing.xml"
cat > "$CP_XML" <<'XML'
<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <description>old configured job</description>
  <properties/>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition">
    <scm class="hudson.plugins.git.GitSCM">
      <userRemoteConfigs><hudson.plugins.git.UserRemoteConfig>
        <url>https://github.com/acme/old.git</url>
        <credentialsId>old-cred</credentialsId>
      </hudson.plugins.git.UserRemoteConfig></userRemoteConfigs>
      <branches><hudson.plugins.git.BranchSpec><name>*/old</name></hudson.plugins.git.BranchSpec></branches>
    </hudson.plugins.git.GitSCM>
    <scriptPath>Jenkinsfile</scriptPath>
  </definition>
</flow-definition>
XML
cp "$CP_XML" "$MOCK_DIR/job.xml"
run_onboard --dry-run
if [ "$LAST_CODE" -eq 0 ] \
  && grep -Fq "dry-run: would update Pipeline job alpha-ci" "$OUT" \
  && [ "$(call_method_count POST "/job/alpha-ci/config.xml")" -eq 0 ] \
  && [ "$(call_method_count POST "/createItem")" -eq 0 ] \
  && [ "$(call_method_count POST "/doDelete")" -eq 0 ] \
  && [ "$(call_method_count POST "/buildWithParameters")" -eq 0 ] \
  && [ "$(backup_count)" -eq 0 ] \
  && cmp -s "$CP_XML" "$MOCK_DIR/job.xml"; then
  pass "FR2 dry-run on existing Pipeline job plans update without write or backup"
else
  fail "FR2 dry-run update (exit $LAST_CODE, backups $(backup_count), out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR4/NFR3: validation failure and timeout
# ---------------------------------------------------------------------------
setup_case
printf '{"number":7,"building":false,"result":"FAILURE"}\n' > "$MOCK_DIR/build.json"
run_onboard
if [ "$LAST_CODE" -eq 1 ] && grep -Fq "validation build #7 finished with FAILURE" "$OUT"; then
  pass "FR4 validation build non-success result fails closed"
else
  fail "FR4 validation failure (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
printf '{"number":7,"building":true,"result":null}\n' > "$MOCK_DIR/build.json"
export JENKINS_ONBOARD_BUILD_TIMEOUT_SECONDS=1
export JENKINS_ONBOARD_POLL_MS=100
run_onboard
unset JENKINS_ONBOARD_BUILD_TIMEOUT_SECONDS JENKINS_ONBOARD_POLL_MS
if [ "$LAST_CODE" -eq 1 ] && grep -Fq "timed out after 1s" "$OUT"; then
  pass "NFR3 validation build timeout is bounded and fails closed"
else
  fail "NFR3 build timeout (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# NFR1: permission/userinfo/metacharacter/redaction checks
# ---------------------------------------------------------------------------
setup_case
chmod 644 "$ENV_FILE"
run_onboard
if [ "$LAST_CODE" -eq 2 ] && grep -Fq "must be mode 0600 or 0400" "$OUT" \
  && ! grep -Fq "super-secret-jenkins-token-sentinel" "$OUT"; then
  pass "NFR1 rejects group/world-readable env file"
else
  fail "NFR1 env mode rejection (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
cat > "$ENV_FILE" <<'ENV'
JENKINS_URL=http://user:pass@jenkins.mock
JENKINS_USER=onboard-service
JENKINS_TOKEN=super-secret-jenkins-token-sentinel
ENV
chmod 600 "$ENV_FILE"
run_onboard
if [ "$LAST_CODE" -eq 2 ] && grep -Fq "must not contain whitespace or userinfo" "$OUT" \
  && ! grep -Fq "super-secret-jenkins-token-sentinel" "$OUT"; then
  pass "NFR1 rejects Jenkins URL userinfo"
else
  fail "NFR1 Jenkins URL userinfo (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
run_onboard --repo-url "https://user:pass@github.com/acme/repo.git"
if [ "$LAST_CODE" -eq 2 ] && grep -Fq "without userinfo" "$OUT"; then
  pass "NFR1 rejects repository URL userinfo"
else
  fail "NFR1 repo URL userinfo (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
run_onboard --verify-command "node --check script.js; rm -rf /"
if [ "$LAST_CODE" -eq 2 ] && grep -Fq "unsupported shell metacharacters" "$OUT"; then
  pass "NFR1 rejects unsafe verify command metacharacters"
else
  fail "NFR1 verify command validation (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
printf '403\n' > "$MOCK_DIR/create.status"
printf 'server rejected super-secret-jenkins-token-sentinel https://user:super-secret-jenkins-token-sentinel@jenkins.mock\n' > "$MOCK_DIR/error.stderr"
run_onboard
if [ "$LAST_CODE" -eq 1 ] && grep -Fq "[REDACTED]" "$OUT" \
  && ! grep -Fq "super-secret-jenkins-token-sentinel" "$OUT" "$MOCK_DIR/argv.log"; then
  pass "NFR1 Jenkins errors are redacted and token never enters argv/output"
else
  fail "NFR1 error redaction (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR3/NFR2: docs checklist and runbook link
# ---------------------------------------------------------------------------
if grep -Fq "onboard-project.sh" "$README" \
  && grep -Fq "default branch" "$README" \
  && grep -Fq "Jenkinsfile.example" "$README" \
  && grep -Fq "service-account token" "$README" \
  && grep -Fq "base_branch" "$README" \
  && grep -Fq "test connection" "$README" \
  && grep -Fq "checkName" "$README" \
  && grep -Fq "requiredCheck" "$README" \
  && grep -Fq "VERIFY_COMMAND" "$README" \
  && grep -Fq "refresh cron" "$README" \
  && grep -Fq "planner-test" "$README" \
  && grep -Fq "doDelete" "$README" \
  && grep -Fq "onboard-project.sh" "$RUNBOOK" \
  && grep -Fq "TICKET_ID" "$RUNBOOK"; then
  pass "FR3 onboarding checklist, rollback and fg-140 runbook link are documented"
else
  fail "FR3 docs checklist/runbook checks"
fi

if [ "$FAIL" -gt 0 ]; then
  printf '%s test(s) failed, %s passed\n' "$FAIL" "$PASS" >&2
  exit 1
fi
printf '%s test(s) passed\n' "$PASS"
