#!/usr/bin/env bash
# Hermetic tests for scripts/jenkins/run-ci-drill.sh (fg-149 FR1-FR4/NFR1-NFR3).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$SCRIPT_DIR/run-ci-drill.sh"
README="$SCRIPT_DIR/README.md"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
RUNBOOK="$ROOT/planning/fg-149-ci-failure-fix-drill/03_ARCHITECT_IMPLEMENTATION.md"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }

if bash -n "$SCRIPT"; then pass "script syntax is valid"; else fail "script syntax is valid"; fi

SHA="94afd7bcc6de8d1d6af43e5268dd694a6b8818e0"
SHA2="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
JENKINS_SENTINEL="sentinel-jenkins-token-drill-7f6e5d4c3b2a"
BACKEND_SENTINEL="sentinel-backend-token-drill-1a2b3c4d"
WEBHOOK_SENTINEL="sentinel-webhook-secret-drill-9z8y7x"

mkdir -p "$TMP/bin"
cat > "$TMP/bin/curl" <<'FAKE_CURL'
#!/usr/bin/env bash
set -euo pipefail
: "${MOCK_DIR:?}"
mkdir -p "$MOCK_DIR/calls" "$MOCK_DIR/uploads" "$MOCK_DIR/jobs"
printf '%s\n' "$@" >> "$MOCK_DIR/argv.log"

out=""
write_fmt=""
method="GET"
url=""
config_file=""
config_seen=0
config_user=0
config_bearer=0
crumb_header=0
session=0
jar_write=""
jar_read=""
upload_src=""
declare -a headers=()
declare -a data_binary=()
while [ "$#" -gt 0 ]; do
  arg="$1"
  case "$arg" in
    --config|-K)
      config_seen=1
      [ "$#" -ge 2 ] && config_file="$2"
      shift 2
      ;;
    -s|--silent|-S|--show-error|-g|--globoff|-f|--fail|-sS|-fsS|-gsS) shift ;;
    --connect-timeout|--max-time) shift 2 ;;
    -o|--output) out="$2"; shift 2 ;;
    -w|--write-out) write_fmt="$2"; shift 2 ;;
    -X|--request) method="$2"; shift 2 ;;
    -H|--header) headers+=("$2"); shift 2 ;;
    -b|--cookie) jar_read="$2"; shift 2 ;;
    -c|--cookie-jar) jar_write="$2"; shift 2 ;;
    --data-binary) data_binary+=("$2"); shift 2 ;;
    -*) shift ;;
    *) url="$arg"; shift ;;
  esac
done

if [ "$config_seen" -eq 1 ] && [ -n "$config_file" ]; then
  config_content="$(cat "$config_file" 2>/dev/null || true)"
  if [[ "$config_content" == *'user = "'* ]]; then config_user=1; fi
  if [[ "$config_content" == *"Authorization: Bearer "* ]]; then config_bearer=1; fi
fi
for h in "${headers[@]}"; do
  case "$h" in
    Jenkins-Crumb:*) crumb_header=1 ;;
  esac
done
if [ -n "$jar_read" ] && [ -f "$jar_read" ] && grep -q JSESSIONID "$jar_read" 2>/dev/null; then
  session=1
fi

count=$(find "$MOCK_DIR/calls" -maxdepth 1 -type f | wc -l | tr -d ' ')
n=$((count + 1))
record="$MOCK_DIR/calls/$n.txt"
upload_path=""
if [ "${#data_binary[@]}" -gt 0 ]; then
  data_val="${data_binary[0]}"
  upload_path="$MOCK_DIR/uploads/$n.data"
  if [ "${data_val#@}" != "$data_val" ]; then
    src="${data_val#@}"
    [ -f "$src" ] && cp "$src" "$upload_path" || : > "$upload_path"
  else
    printf '%s' "$data_val" > "$upload_path"
  fi
fi
{
  printf 'method=%s\n' "$method"
  printf 'url=%s\n' "$url"
  printf 'config_seen=%s\n' "$config_seen"
  printf 'config_user=%s\n' "$config_user"
  printf 'config_bearer=%s\n' "$config_bearer"
  printf 'crumb_header=%s\n' "$crumb_header"
  printf 'session=%s\n' "$session"
  [ -n "$upload_path" ] && printf 'upload=%s\n' "$upload_path"
} > "$record"

status_from() {
  local file="$MOCK_DIR/$1"
  if [ -f "$file" ]; then cat "$file" | tr -d '[:space:]'; else printf '%s' "$2"; fi
}

respond_text() {
  local status="$1" text="$2"
  if [ -n "$out" ]; then printf '%s' "$text" > "$out"; fi
  if [ -n "$write_fmt" ]; then printf '%s' "$status"; fi
}

respond_file() {
  local status="$1" file="$2"
  if [ ! -f "$file" ]; then
    respond_text 500 '{"error":"missing mock response"}'
    exit 0
  fi
  if [ -n "$out" ]; then cat "$file" > "$out"; fi
  if [ -n "$write_fmt" ]; then printf '%s' "$status"; fi
}

if [[ "$url" =~ /crumbIssuer/api/json$ ]]; then
  if [ -n "$jar_write" ]; then
    printf '# Netscape HTTP Cookie File\njenkins.mock\tFALSE\t/\tFALSE\t0\tJSESSIONID\tmock-session\n' > "$jar_write"
  fi
  respond_text 200 '{"crumb":"mock-crumb","crumbRequestField":"Jenkins-Crumb"}'
  exit 0
fi

if [[ "$url" =~ /job/([^/]+)/api/json$ ]]; then
  job="${BASH_REMATCH[1]}"
  if [ -f "$MOCK_DIR/jobs/$job.xml" ]; then
    respond_text 200 "{\"name\":\"$job\"}"
  else
    respond_text 404 '{}'
  fi
  exit 0
fi

if [[ "$url" =~ /job/([^/]+)/config\.xml$ ]]; then
  job="${BASH_REMATCH[1]}"
  if [ "$method" = "POST" ]; then
    status="$(status_from config.status 200)"
    if [ "$status" = "200" ] || [ "$status" = "201" ] || [ "$status" = "302" ]; then
      [ -n "$upload_path" ] && [ -f "$upload_path" ] && cp "$upload_path" "$MOCK_DIR/jobs/$job.xml"
    fi
    respond_text "$status" '{"ok":true}'
  else
    if [ -f "$MOCK_DIR/jobs/$job.xml" ]; then
      respond_file 200 "$MOCK_DIR/jobs/$job.xml"
    else
      respond_text 404 '{}'
    fi
  fi
  exit 0
fi

if [[ "$url" =~ /createItem\?name=([^&]+)$ ]]; then
  job="${BASH_REMATCH[1]}"
  status="$(status_from create.status 200)"
  if [ "$status" = "200" ] || [ "$status" = "201" ] || [ "$status" = "302" ]; then
    [ -n "$upload_path" ] && [ -f "$upload_path" ] && cp "$upload_path" "$MOCK_DIR/jobs/$job.xml"
  fi
  respond_text "$status" '{"ok":true}'
  exit 0
fi

if [[ "$url" =~ /job/([^/]+)/doDelete$ ]]; then
  job="${BASH_REMATCH[1]}"
  status="$(status_from delete.status 200)"
  if [ "$status" = "200" ] || [ "$status" = "204" ] || [ "$status" = "302" ]; then
    rm -f "$MOCK_DIR/jobs/$job.xml"
  fi
  respond_text "$status" ''
  exit 0
fi

if [[ "$url" =~ /v1/git/[0-9]+/review/checks$ ]]; then
  status="$(status_from checks.status 200)"
  respond_file "$status" "$MOCK_DIR/checks.json"
  exit 0
fi

if [[ "$url" =~ /v1/git/[0-9]+/review/merge$ ]]; then
  status="$(status_from merge.status 409)"
  respond_file "$status" "$MOCK_DIR/merge.json"
  exit 0
fi

if [[ "$url" =~ /v1/tickets/[0-9]+/ci/builds/[^/]+/logs\? ]]; then
  status="$(status_from logs.status 200)"
  respond_file "$status" "$MOCK_DIR/logs.json"
  exit 0
fi

if [[ "$url" =~ /v1/tickets/[0-9]+/ci/builds\? ]]; then
  status="$(status_from builds.status 200)"
  respond_file "$status" "$MOCK_DIR/builds.json"
  exit 0
fi

respond_text 404 '{}'
FAKE_CURL
chmod +x "$TMP/bin/curl"
export PATH="$TMP/bin:$PATH"

setup_case() {
  CASE="$TMP/case-$RANDOM-$RANDOM"
  MOCK_DIR="$CASE/mock"
  BACKUP_DIR="$CASE/backups"
  STATE_DIR="$CASE/state"
  ENV_FILE="$CASE/drill.env"
  OUT="$CASE/out.log"
  mkdir -p "$MOCK_DIR/jobs" "$BACKUP_DIR" "$STATE_DIR"
  : > "$MOCK_DIR/argv.log"
  cat > "$ENV_FILE" <<EOF
JENKINS_URL=http://jenkins.mock/
JENKINS_USER=drill-service
JENKINS_TOKEN=$JENKINS_SENTINEL
BACKEND_URL=http://backend.mock/api/
BACKEND_TOKEN=$BACKEND_SENTINEL
JENKINS_WEBHOOK_SECRET=$WEBHOOK_SENTINEL
EOF
  chmod 600 "$ENV_FILE"
  export MOCK_DIR
  export CI_DRILL_ENV_FILE="$ENV_FILE"
  export CI_DRILL_BACKUP_DIR="$BACKUP_DIR"
  export CI_DRILL_STATE_DIR="$STATE_DIR"
  export CI_DRILL_CONNECT_TIMEOUT_SECONDS=1
  export CI_DRILL_MAX_TIME_SECONDS=2
  export CI_DRILL_ALLOWED_PROJECT_IDS="9"
  export CI_DRILL_ALLOWED_REPOS="proundmega/planner-test"
  export CI_DRILL_ALLOWED_JOBS="drill-job"
  export CI_DRILL_ALLOWED_SOURCE_JOBS="planner-test"
  export CI_DRILL_ALLOWED_JENKINS_URLS="http://jenkins.mock"
  export CI_DRILL_ALLOWED_BACKEND_URLS="http://backend.mock/api"
  unset JENKINS_URL JENKINS_USER JENKINS_TOKEN BACKEND_URL BACKEND_TOKEN JENKINS_WEBHOOK_SECRET GITHUB_TOKEN GH_TOKEN AI_API_KEY
  write_source_job
}

write_source_job() {
  cat > "$MOCK_DIR/jobs/planner-test.xml" <<'XML'
<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <description>planner-test source job</description>
  <properties>
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
        <hudson.model.BooleanParameterDefinition>
          <name>CI_SMOKE_FAIL</name>
          <description>smoke failure toggle</description>
          <defaultValue>false</defaultValue>
        </hudson.model.BooleanParameterDefinition>
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>
  </properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition">
    <scm class="hudson.plugins.git.GitSCM">
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>https://github.com/proundmega/planner-test.git</url>
          <credentialsId>1</credentialsId>
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
    </scm>
  </definition>
</flow-definition>
XML
}

write_target_job() {
  cat > "$MOCK_DIR/jobs/drill-job.xml" <<'XML'
<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <description>pre-existing disposable target job</description>
  <properties>
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
        <hudson.model.BooleanParameterDefinition>
          <name>CI_SMOKE_FAIL</name>
          <description>smoke failure toggle</description>
          <defaultValue>false</defaultValue>
        </hudson.model.BooleanParameterDefinition>
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>
  </properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition">
    <scm class="hudson.plugins.git.GitSCM">
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>https://github.com/proundmega/planner-test.git</url>
          <credentialsId>1</credentialsId>
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
    </scm>
  </definition>
</flow-definition>
XML
}

run_drill() {
  local phase="$1"; shift
  set +e
  "$SCRIPT" \
    --allow-disposable \
    --project-id 9 \
    --repo proundmega/planner-test \
    --job drill-job \
    --env-file "$ENV_FILE" \
    --phase "$phase" "$@" >"$OUT" 2>&1
  LAST_CODE=$?
  set -e
}

run_drill_raw() {
  set +e
  "$SCRIPT" "$@" >"$OUT" 2>&1
  LAST_CODE=$?
  set -e
}

call_files() { find "$MOCK_DIR/calls" -maxdepth 1 -type f 2>/dev/null | sort; }
all_calls_count() { find "$MOCK_DIR/calls" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' '; }
call_method_count() {
  local method="$1" pattern="$2" count=0 file
  for file in $(call_files); do
    if grep -Fxq "method=$method" "$file" 2>/dev/null && grep -Fq "$pattern" "$file" 2>/dev/null; then
      count=$((count + 1))
    fi
  done
  printf '%s' "$count"
}
backup_count() { find "$BACKUP_DIR" -maxdepth 1 -type f 2>/dev/null | wc -l | tr -d ' '; }
state_file() { printf '%s/%s.json' "$STATE_DIR" "drill-job"; }

write_checks() {
  local head="$1" state="$2" gate="$3" check_name="$4" check_state="$5"
  cat > "$MOCK_DIR/checks.json" <<JSON
{"success":true,"data":{"headSha":"$head","state":"$state","gate":{"state":"$gate","reason":"check_failed","missing":[]},"checks":[{"name":"$check_name","source":"jenkins","state":"$check_state"}]}}
JSON
}

write_merge_blocked() {
  cat > "$MOCK_DIR/merge.json" <<'JSON'
{"success":false,"error":{"code":"CONFLICT","message":"Required checks are not green (failure)","details":{"reason":"required_check_failed","state":"failure","missing":[],"checks":[]}}}
JSON
  printf '409\n' > "$MOCK_DIR/merge.status"
}

write_builds() {
  local sha="$1" status="$2" id="${3:-build-1}"
  cat > "$MOCK_DIR/builds.json" <<JSON
{"success":true,"data":{"configured":true,"enabled":true,"limit":50,"offset":0,"builds":[{"id":"$id","headSha":"$sha","status":"$status","jobPath":"planner-test","buildNumber":9}]}}
JSON
}

write_logs() {
  local text="$1" truncated="${2:-false}"
  jq -n --arg text "$text" --argjson truncated "$truncated" \
    '{success:true,data:{text:$text,nextOffset:(($text|length)),truncated:$truncated}}' \
    > "$MOCK_DIR/logs.json"
}

# ---------------------------------------------------------------------------
# Guards (NFR3)
# ---------------------------------------------------------------------------
setup_case
run_drill_raw --phase prepare --project-id 9 --repo proundmega/planner-test --job drill-job --env-file "$ENV_FILE"
if [ "$LAST_CODE" -eq 2 ] && grep -Fq -- '--allow-disposable' "$OUT" && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3 missing --allow-disposable refuses before network"
else
  fail "NFR3 missing allow-disposable (exit $LAST_CODE, calls $(all_calls_count), out: $(cat "$OUT"))"
fi

setup_case
export CI_DRILL_ALLOWED_PROJECT_IDS="10"
run_drill prepare
if [ "$LAST_CODE" -eq 2 ] && grep -Fq 'not in the explicit disposable allowlist' "$OUT" && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3 project outside explicit allowlist is refused before network"
else
  fail "NFR3 project allowlist (exit $LAST_CODE, calls $(all_calls_count), out: $(cat "$OUT"))"
fi

setup_case
export CI_DRILL_ALLOWED_REPOS="acme/other"
run_drill prepare
if [ "$LAST_CODE" -eq 2 ] && grep -Fq 'repo proundmega/planner-test is not in' "$OUT" && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3 repo outside explicit allowlist is refused before network"
else
  fail "NFR3 repo allowlist (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
export CI_DRILL_ALLOWED_JOBS="other-job"
run_drill prepare
if [ "$LAST_CODE" -eq 2 ] && grep -Fq 'job drill-job is not in' "$OUT" && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3 job outside explicit allowlist is refused before network"
else
  fail "NFR3 job allowlist (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
export CI_DRILL_ALLOWED_JENKINS_URLS="http://prod-jenkins.example"
run_drill prepare
if [ "$LAST_CODE" -eq 2 ] && grep -Fq 'Jenkins URL is not in the explicit disposable allowlist' "$OUT" && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3 production/non-allowlisted Jenkins URL is refused before network"
else
  fail "NFR3 Jenkins URL allowlist (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
unset CI_DRILL_ALLOWED_REPOS
run_drill prepare
if [ "$LAST_CODE" -eq 2 ] && grep -Fq 'explicit --allowed-repos' "$OUT" && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3 missing explicit allowlist is refused"
else
  fail "NFR3 missing allowlist (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
chmod 644 "$ENV_FILE"
run_drill prepare
if [ "$LAST_CODE" -eq 2 ] && grep -Fq 'must be mode 0600 or 0400' "$OUT" \
  && ! grep -Fq "$JENKINS_SENTINEL" "$OUT" && ! grep -Fq "$BACKEND_SENTINEL" "$OUT" \
  && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3/FR1 rejects group/world-readable env file without leaking tokens"
else
  fail "NFR3 env mode (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
# Missing explicit backend allowlist test
unset CI_DRILL_ALLOWED_BACKEND_URLS
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test
if [ "$LAST_CODE" -eq 2 ] && grep -Fq 'explicit --allowed-backend-url' "$OUT" && [ "$(all_calls_count)" -eq 0 ]; then
  pass "NFR3 verify phase requires explicit backend URL allowlist"
else
  fail "NFR3 backend allowlist (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# Dry-run (FR1/NFR3)
# ---------------------------------------------------------------------------
setup_case
run_drill prepare --source-job planner-test --dry-run
if [ "$LAST_CODE" -eq 0 ] && grep -Fq 'dry-run: would prepare disposable job=drill-job' "$OUT" \
  && [ "$(all_calls_count)" -eq 0 ] && [ "$(backup_count)" -eq 0 ] && [ ! -e "$(state_file)" ]; then
  pass "FR1/NFR3 prepare dry-run validates guards and plans without network/mutation/state"
else
  fail "FR1 dry-run (exit $LAST_CODE, calls $(all_calls_count), out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR1/NFR1/NFR2/NFR3: prepare clone, restore and cleanup created job
# ---------------------------------------------------------------------------
setup_case
run_drill prepare --source-job planner-test
if [ "$LAST_CODE" -eq 0 ] && [ -f "$MOCK_DIR/jobs/drill-job.xml" ] \
  && grep -Fq '<name>CI_SMOKE_FAIL</name>' "$MOCK_DIR/jobs/drill-job.xml" \
  && grep -Fq '<defaultValue>true</defaultValue>' "$MOCK_DIR/jobs/drill-job.xml" \
  && grep -Fq 'https://github.com/proundmega/planner-test.git' "$MOCK_DIR/jobs/drill-job.xml" \
  && [ "$(backup_count)" -eq 1 ] \
  && [ "$(stat -c '%a' "$(find "$BACKUP_DIR" -maxdepth 1 -type f | head -n1)")" = "600" ] \
  && grep -Fq '<defaultValue>false</defaultValue>' "$(find "$BACKUP_DIR" -maxdepth 1 -type f | head -n1)" \
  && [ "$(stat -c '%a' "$(state_file)")" = "600" ] \
  && jq -e '.created == true and .job == "drill-job" and .projectId == "9"
      and .repo == "proundmega/planner-test" and .backupFile != null' "$(state_file)" >/dev/null \
  && [ "$(call_method_count POST '/createItem?name=drill-job')" -eq 1 ] \
  && [ "$(call_method_count GET '/job/planner-test/config.xml')" -eq 1 ] \
  && grep -Fq 'created=true' "$OUT"; then
  pass "FR1 clone source job, set CI_SMOKE_FAIL=true, back up mode-0600 config and record state"
else
  fail "FR1 prepare clone (exit $LAST_CODE, backups $(backup_count), out: $(cat "$OUT"))"
fi
CREATE_CALL="$(grep -RFl '/createItem?name=drill-job' "$MOCK_DIR/calls" | head -n1)"
if [ -n "$CREATE_CALL" ] && grep -Fxq 'config_seen=1' "$CREATE_CALL" \
  && grep -Fxq 'config_user=1' "$CREATE_CALL" && grep -Fxq 'crumb_header=1' "$CREATE_CALL" \
  && grep -Fxq 'session=1' "$CREATE_CALL"; then
  pass "FR1 Jenkins mutation uses private curl config, crumb and session cookie"
else
  fail "FR1 Jenkins auth/crumb/session on create"
fi
if ! grep -RFq "$JENKINS_SENTINEL" "$OUT" "$MOCK_DIR/argv.log" "$MOCK_DIR/jobs" "$BACKUP_DIR" "$STATE_DIR" \
  && ! grep -RFq "$BACKEND_SENTINEL" "$OUT" "$MOCK_DIR/argv.log" "$MOCK_DIR/jobs" "$BACKUP_DIR" "$STATE_DIR" \
  && ! grep -RFq "$WEBHOOK_SENTINEL" "$OUT" "$MOCK_DIR/argv.log" "$MOCK_DIR/jobs" "$BACKUP_DIR" "$STATE_DIR"; then
  pass "NFR1/NFR2 tokens and webhook secret absent from logs/argv/config/backup/state"
else
  fail "NFR1 token leaked in drill artifacts"
fi

run_drill prepare --source-job planner-test
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'previous drill state exists' "$OUT"; then
  pass "FR1 prepare refuses to overwrite existing drill state"
else
  fail "FR1 existing state refusal (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

run_drill restore
if [ "$LAST_CODE" -eq 0 ] && grep -Fq '<defaultValue>false</defaultValue>' "$MOCK_DIR/jobs/drill-job.xml" \
  && [ "$(call_method_count POST '/job/drill-job/config.xml')" -eq 1 ] && grep -Fq 'restored drill job=drill-job' "$OUT"; then
  pass "FR1 restore uploads saved original pass config"
else
  fail "FR1 restore (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

run_drill cleanup
if [ "$LAST_CODE" -eq 0 ] && [ ! -e "$MOCK_DIR/jobs/drill-job.xml" ] \
  && [ "$(call_method_count POST '/job/drill-job/doDelete')" -eq 1 ] \
  && [ "$(backup_count)" -eq 0 ] && [ ! -e "$(state_file)" ] \
  && grep -Fq 'deleted drill-created job=drill-job' "$OUT"; then
  pass "FR1/NFR3 cleanup deletes only drill-created exact job and removes state/backup"
else
  fail "FR1 cleanup created (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR1/NFR2: pre-existing job update + cleanup restores without delete
# ---------------------------------------------------------------------------
setup_case
write_target_job
run_drill prepare
if [ "$LAST_CODE" -eq 0 ] && grep -Fq '<defaultValue>true</defaultValue>' "$MOCK_DIR/jobs/drill-job.xml" \
  && [ "$(call_method_count POST '/job/drill-job/config.xml')" -eq 1 ] \
  && [ "$(call_method_count POST '/createItem')" -eq 0 ] \
  && [ "$(call_method_count GET '/job/planner-test/config.xml')" -eq 0 ] \
  && [ "$(backup_count)" -eq 1 ] && jq -e '.created == false' "$(state_file)" >/dev/null; then
  pass "FR1 pre-existing disposable job is backed up and updated to fail default"
else
  fail "FR1 prepare update (exit $LAST_CODE, out: $(cat "$OUT"))"
fi
run_drill cleanup
if [ "$LAST_CODE" -eq 0 ] && [ -f "$MOCK_DIR/jobs/drill-job.xml" ] \
  && grep -Fq 'pre-existing disposable target job' "$MOCK_DIR/jobs/drill-job.xml" \
  && grep -Fq '<defaultValue>false</defaultValue>' "$MOCK_DIR/jobs/drill-job.xml" \
  && [ "$(call_method_count POST '/job/drill-job/doDelete')" -eq 0 ] \
  && [ "$(call_method_count POST '/job/drill-job/config.xml')" -eq 2 ] \
  && [ "$(backup_count)" -eq 0 ] && [ ! -e "$(state_file)" ] \
  && grep -Fq 'restored pre-existing job=drill-job' "$OUT"; then
  pass "FR1/NFR3 cleanup restores pre-existing job config and never deletes it"
else
  fail "FR1 cleanup pre-existing (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR1/NFR1 edge failures: missing parameter, repo mismatch, token in config
# ---------------------------------------------------------------------------
setup_case
cat > "$MOCK_DIR/jobs/planner-test.xml" <<'XML'
<flow-definition><properties/><definition><url>https://github.com/proundmega/planner-test.git</url></definition></flow-definition>
XML
run_drill prepare --source-job planner-test
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'missing CI_SMOKE_FAIL' "$OUT" \
  && [ ! -e "$MOCK_DIR/jobs/drill-job.xml" ] && [ ! -e "$(state_file)" ] \
  && [ "$(call_method_count POST '/createItem')" -eq 0 ]; then
  pass "FR1 source job lacking CI_SMOKE_FAIL fails closed before mutation"
else
  fail "FR1 missing CI_SMOKE_FAIL (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
write_target_job
sed -i 's#proundmega/planner-test#acme/other-repo#' "$MOCK_DIR/jobs/drill-job.xml"
run_drill prepare
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'does not reference disposable repo proundmega/planner-test' "$OUT" \
  && [ "$(backup_count)" -eq 0 ] && [ "$(call_method_count POST '/job/drill-job/config.xml')" -eq 0 ]; then
  pass "FR1 target job for another repo fails before backup/mutation"
else
  fail "FR1 repo mismatch (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
write_target_job
printf '%s\n' "<!-- leaked $JENKINS_SENTINEL -->" >> "$MOCK_DIR/jobs/drill-job.xml"
run_drill prepare
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'refusing to back it up' "$OUT" \
  && ! grep -RFq "$JENKINS_SENTINEL" "$OUT" "$BACKUP_DIR" "$MOCK_DIR/argv.log" \
  && [ "$(backup_count)" -eq 0 ] && [ "$(call_method_count POST '/job/drill-job/config.xml')" -eq 0 ]; then
  pass "NFR1 existing config containing a secret is refused/redacted without backup or mutation"
else
  fail "NFR1 secret config backup refusal (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR2/FR3/NFR1: verify-failure blocked gate and bounded redacted context
# ---------------------------------------------------------------------------
setup_verify_case() {
  setup_case
  write_merge_blocked
  write_builds "$SHA" failure build-fail-1
  write_logs $'FAILURE: smoke failure marker\nverify output line\n' false
  write_checks "$SHA" failure failure planner-test failure
}

setup_verify_case
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 64
MERGE_CALL="$(grep -RFl 'review/merge' "$MOCK_DIR/calls" | head -n1)"
if [ "$LAST_CODE" -eq 0 ] && grep -Fq 'verified failure:' "$OUT" \
  && grep -Fq 'state=failure' "$OUT" && grep -Fq 'gate=failure' "$OUT" \
  && grep -Fq 'merge=409' "$OUT" && grep -Fq 'build=build-fail-1' "$OUT" \
  && grep -Fq 'status=failure' "$OUT" && grep -Fq 'log_chars=' "$OUT" \
  && [ "$(call_method_count GET '/review/checks')" -eq 1 ] \
  && [ "$(call_method_count POST '/review/merge')" -eq 1 ] \
  && [ "$(call_method_count GET '/ci/builds?limit=50')" -eq 1 ] \
  && [ "$(call_method_count GET '/logs?limit=64')" -eq 1 ] \
  && [ -n "$MERGE_CALL" ] && grep -Fq "\"expectedHeadSha\":\"$SHA\"" "$(grep '^upload=' "$MERGE_CALL" | cut -d= -f2-)" \
  && ! grep -RFq "$JENKINS_SENTINEL" "$OUT" "$MOCK_DIR/argv.log" \
  && ! grep -RFq "$BACKEND_SENTINEL" "$OUT" "$MOCK_DIR/argv.log"; then
  pass "FR2/FR3 verify-failure checks failure gate, exact-SHA blocked merge 409 and bounded log/build evidence"
else
  fail "FR2/FR3 verify-failure (exit $LAST_CODE, out: $(cat "$OUT"))"
fi
BACKEND_CALL="$(grep -RFl 'review/checks' "$MOCK_DIR/calls" | head -n1)"
if [ -n "$BACKEND_CALL" ] && grep -Fxq 'config_seen=1' "$BACKEND_CALL" \
  && grep -Fxq 'config_bearer=1' "$BACKEND_CALL"; then
  pass "NFR1 backend authorization is passed via private curl config, not argv"
else
  fail "NFR1 backend auth config"
fi

setup_verify_case
write_checks "$SHA" success success planner-test success
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'not in failure state' "$OUT" \
  && [ "$(call_method_count POST '/review/merge')" -eq 0 ] \
  && [ "$(call_method_count GET '/ci/builds')" -eq 0 ]; then
  pass "FR2 verify-failure fails closed before merge/build checks when checks are already green"
else
  fail "FR2 verify-failure green guard (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_verify_case
write_checks "$SHA2" failure failure planner-test failure
write_builds "$SHA2" failure build-stale
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'does not match expected exact SHA' "$OUT" \
  && [ "$(call_method_count POST '/review/merge')" -eq 0 ]; then
  pass "FR2 stale/other SHA evidence cannot pass exact-SHA drill verification"
else
  fail "FR2 verify-failure SHA mismatch (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_verify_case
cat > "$MOCK_DIR/merge.json" <<'JSON'
{"success":true,"data":{"merged":true}}
JSON
printf '200\n' > "$MOCK_DIR/merge.status"
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'merge was not blocked with 409' "$OUT"; then
  pass "FR2 verify-failure fails loudly if merge is not blocked on failed check"
else
  fail "FR2 merge not blocked detection (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_verify_case
write_logs "FAILURE with $JENKINS_SENTINEL in output" false
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 128
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'contained a secret value (redacted)' "$OUT" \
  && ! grep -Fq "$JENKINS_SENTINEL" "$OUT" && ! grep -Fq "$JENKINS_SENTINEL" "$MOCK_DIR/argv.log"; then
  pass "NFR1 verify-failure detects a secret in log excerpt and keeps output redacted"
else
  fail "NFR1 log secret scan (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_verify_case
write_logs "FAILURE with ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 token" false
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 128
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'credential-shaped token (redacted)' "$OUT" \
  && ! grep -Fq 'ghp_AbCdEf' "$OUT"; then
  pass "NFR1 verify-failure rejects credential-shaped tokens in log excerpt"
else
  fail "NFR1 log token scan (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_verify_case
write_logs "0123456789abcdefghijklmnopqrstuvwxyz" false
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 16
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'CI log excerpt exceeded requested bound' "$OUT"; then
  pass "NFR3 verify-failure fails closed when log excerpt exceeds requested bound"
else
  fail "NFR3 log bound (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# Missing required check or build status.
setup_verify_case
write_checks "$SHA" failure failure other-check failure
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'required check planner-test is not failed' "$OUT"; then
  pass "FR2 verify-failure requires the named Jenkins check to be failed"
else
  fail "FR2 named check failure (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_verify_case
write_builds "$SHA" success build-wrong
run_drill verify-failure --ticket-id 1 --expected-sha "$SHA" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'no failure CI build found for exact SHA' "$OUT"; then
  pass "FR3 verify-failure requires an exact-SHA failure build"
else
  fail "FR3 failure build requirement (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR3: verify-fix green checks/build and redacted bounded logs
# ---------------------------------------------------------------------------
setup_case
write_checks "$SHA2" success success planner-test success
write_builds "$SHA2" success build-fix-2
write_logs $'FIXED: green build marker\n' false
run_drill verify-fix --ticket-id 1 --expected-sha "$SHA2" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 0 ] && grep -Fq 'verified fix:' "$OUT" \
  && grep -Fq 'state=success' "$OUT" && grep -Fq 'gate=success' "$OUT" \
  && grep -Fq 'merge=n/a' "$OUT" && grep -Fq 'build=build-fix-2' "$OUT" \
  && grep -Fq 'status=success' "$OUT" \
  && [ "$(call_method_count POST '/review/merge')" -eq 0 ] \
  && ! grep -RFq "$JENKINS_SENTINEL" "$OUT" "$MOCK_DIR/argv.log"; then
  pass "FR3 verify-fix confirms exact-SHA green checks/build and bounded redacted logs"
else
  fail "FR3 verify-fix (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
write_checks "$SHA2" failure failure planner-test failure
write_builds "$SHA2" success build-fix-2
write_logs 'green log' false
run_drill verify-fix --ticket-id 1 --expected-sha "$SHA2" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'review checks are not green' "$OUT"; then
  pass "FR3 verify-fix fails closed when checks are not green"
else
  fail "FR3 verify-fix non-green (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

setup_case
write_checks "$SHA2" success success planner-test success
write_builds "$SHA" success build-old
write_logs 'green log' false
run_drill verify-fix --ticket-id 1 --expected-sha "$SHA2" --check-name planner-test --log-limit 64
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'no success CI build found for exact SHA' "$OUT"; then
  pass "FR3 verify-fix refuses stale build success at another SHA"
else
  fail "FR3 verify-fix stale build (exit $LAST_CODE, out: $(cat "$OUT"))"
fi

# ---------------------------------------------------------------------------
# FR4/FR3 docs: drill runbook/checklist and UI/cleanup/sentinel steps
# ---------------------------------------------------------------------------
if grep -Fq 'run-ci-drill.sh' "$README" \
  && grep -Fq -- '--allow-disposable' "$README" \
  && grep -Fq 'CI_SMOKE_FAIL=true' "$README" \
  && grep -Fq 'verify-failure' "$README" \
  && grep -Fq 'verify-fix' "$README" \
  && grep -Fq 'ci.log_read' "$README" \
  && grep -Fq 'bounded' "$README" \
  && grep -Fq 'redacted' "$README" \
  && grep -Fq 'UI' "$README" \
  && grep -Fq 'Project Detail CI panel' "$README" \
  && grep -Fq 'sentinel' "$README" \
  && grep -Fq 'cleanup' "$README" \
  && grep -Fq 'disposable' "$README" \
  && grep -Fq 'PR' "$README" \
  && grep -Fq 'branch' "$README" \
  && grep -Fq 'refresh state' "$README" \
  && grep -Fq 'restore' "$README" \
  && grep -Fq 'JENKINS_WEBHOOK_SECRET' "$README"; then
  pass "FR3/FR4 README has failure/fix drill runbook, UI/cleanup checklist and sentinel guidance"
else
  fail "FR3/FR4 drill docs checklist"
fi

if [ "$FAIL" -gt 0 ]; then
  printf '%s test(s) failed, %s passed\n' "$FAIL" "$PASS" >&2
  exit 1
fi
printf '%s test(s) passed\n' "$PASS"
