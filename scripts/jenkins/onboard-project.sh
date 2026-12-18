#!/usr/bin/env bash
# Idempotent Jenkins Pipeline-from-SCM onboarding for a repository (fg-147).
#
# Creates or updates a parameterized Pipeline job from a tracked Jenkinsfile
# template, backs up existing job XML before mutation, verifies the five fixed
# CI parameters, and runs a bounded outbound validation build for an exact SHA.
set -euo pipefail
umask 077

ENV_FILE="${JENKINS_ENV_FILE:-$HOME/.config/opencode/jenkins.env}"
BACKUP_DIR="${JENKINS_ONBOARD_BACKUP_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-jenkins-onboarding/backups}"
POLL_MS="${JENKINS_ONBOARD_POLL_MS:-500}"
BUILD_TIMEOUT_SECONDS="${JENKINS_ONBOARD_BUILD_TIMEOUT_SECONDS:-600}"
CONNECT_TIMEOUT="${JENKINS_ONBOARD_CONNECT_TIMEOUT_SECONDS:-5}"
MAX_TIME="${JENKINS_ONBOARD_MAX_TIME_SECONDS:-20}"

CURL_BIN="${CURL_BIN:-curl}"
JQ_BIN="${JQ_BIN:-jq}"

JENKINS_URL="${JENKINS_URL:-}"
JENKINS_USER="${JENKINS_USER:-}"
JENKINS_TOKEN="${JENKINS_TOKEN:-}"

REPO_URL=""
JOB_NAME=""
BRANCH=""
CREDENTIALS_ID=""
JENKINSFILE_PATH="Jenkinsfile"
VERIFY_COMMAND="node --check script.js"
VALIDATION_SHA="${JENKINS_ONBOARD_VALIDATION_SHA:-}"
DRY_RUN=0
FORCE_RECREATE=0

WORK_DIR=""
JAR=""
CRUMB_FIELD=""
CRUMB_VALUE=""
JOB_EXISTS=0
BACKUP_FILE=""

usage() {
  cat <<'EOF'
Usage: scripts/jenkins/onboard-project.sh [options]

Required:
  --repo-url <url>          HTTPS or git@host:path repository URL (no userinfo)
  --job <name>              Jenkins Pipeline job name
  --branch <name>           Default/base branch for the job branch spec
  --credentials-id <id>     Existing Jenkins SCM credentials ID

Optional:
  --jenkinsfile-path <path> Repo path to Jenkinsfile (default: Jenkinsfile)
  --verify-command <cmd>    Safe verification command hook (default: node --check script.js)
  --validation-sha <sha>    Exact commit SHA for the validation build; if omitted
                            `git ls-remote` resolves the branch head
  --dry-run                 Show planned create/update/recreate without mutating
  --force-recreate          Required to delete/recreate an existing non-Pipeline
                            job (or to force a recreate)
  --env-file <file>         Private Jenkins env file (mode 0600/0400; or
                            JENKINS_ENV_FILE)
  -h, --help                Show this help

Environment:
  JENKINS_ONBOARD_BACKUP_DIR             backup directory
  JENKINS_ONBOARD_POLL_MS                validation poll interval (default 500)
  JENKINS_ONBOARD_BUILD_TIMEOUT_SECONDS  validation timeout (default 600)
  JENKINS_ONBOARD_CONNECT_TIMEOUT_SECONDS default 5
  JENKINS_ONBOARD_MAX_TIME_SECONDS       per-request timeout (default 20)

The script uses outbound Jenkins APIs only and never requires a webhook URL.
The Jenkins token is passed through private curl config, never argv, XML, backups
or logs.
EOF
}

log_line() {
  local level="$1" stream="$2"
  shift 2
  local message
  message="$(redact_text "$*")"
  if [ "${#message}" -gt 1000 ]; then
    message="${message:0:1000}...[truncated]"
  fi
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $level $message"
  if [ "$stream" = "2" ]; then
    printf '%s\n' "$line" >&2
  else
    printf '%s\n' "$line"
  fi
}

log_info() { log_line INFO 1 "$*"; }
log_warn() { log_line WARN 2 "$*"; }
log_error() { log_line ERROR 2 "$*"; }

redact_text() {
  local text="${1:-}"
  local secret
  for secret in "${JENKINS_TOKEN:-}" "${GH_TOKEN:-}" "${GITHUB_TOKEN:-}"; do
    [ -n "$secret" ] || continue
    text="${text//"$secret"/[REDACTED]}"
  done
  printf '%s' "$text" | sed -E 's#(https?://)[^/@[:space:]]+@#\1[REDACTED]@#g'
}

fail_usage() {
  log_error "$*"
  exit 2
}

need_command() {
  command -v "$1" >/dev/null 2>&1 || fail_usage "missing required command: $1"
}

require_deps() {
  need_command "$CURL_BIN"
  need_command "$JQ_BIN"
  need_command awk
  need_command sed
  need_command grep
  need_command tr
  need_command cmp
  need_command stat
  need_command sleep
  need_command mktemp
  need_command chmod
  need_command cp
  need_command mv
  need_command date
}

validate_int() {
  local name="$1" value="$2" min="$3" max="$4"
  case "$value" in
    ''|*[!0-9]*) fail_usage "$name must be an integer between $min and $max" ;;
  esac
  if [ "$value" -lt "$min" ] || [ "$value" -gt "$max" ]; then
    fail_usage "$name must be an integer between $min and $max"
  fi
}

validate_settings() {
  validate_int JENKINS_ONBOARD_POLL_MS "$POLL_MS" 1 60000
  validate_int JENKINS_ONBOARD_BUILD_TIMEOUT_SECONDS "$BUILD_TIMEOUT_SECONDS" 1 86400
  validate_int JENKINS_ONBOARD_CONNECT_TIMEOUT_SECONDS "$CONNECT_TIMEOUT" 1 300
  validate_int JENKINS_ONBOARD_MAX_TIME_SECONDS "$MAX_TIME" 1 3600
}

load_env_file() {
  [ -f "$ENV_FILE" ] || fail_usage "Jenkins env file not found: $ENV_FILE"
  local mode
  mode=$(stat -c '%a' "$ENV_FILE" 2>/dev/null || true)
  case "$mode" in
    600|400) ;;
    *) fail_usage "Jenkins env file must be mode 0600 or 0400 (got ${mode:-unknown}): $ENV_FILE" ;;
  esac
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  [ -n "$JENKINS_URL" ] || fail_usage "JENKINS_URL is required in $ENV_FILE"
  [ -n "$JENKINS_USER" ] || fail_usage "JENKINS_USER is required in $ENV_FILE"
  [ -n "$JENKINS_TOKEN" ] || fail_usage "JENKINS_TOKEN is required in $ENV_FILE"
  case "$JENKINS_URL" in
    http://*|https://*) ;;
    *) fail_usage "JENKINS_URL must be an http(s) URL" ;;
  esac
  if printf '%s' "$JENKINS_URL" | grep -Eq '[[:space:]@]'; then
    fail_usage "JENKINS_URL must not contain whitespace or userinfo"
  fi
  JENKINS_URL="${JENKINS_URL%/}"
  case "$JENKINS_USER$JENKINS_TOKEN" in
    *$'\n'*|*$'\r'*) fail_usage "Jenkins credentials must not contain newlines" ;;
  esac
}

validate_branch_ref() {
  local ref="${1:-}"
  [ -n "$ref" ] || return 1
  [ "${#ref}" -le 255 ] || return 1
  case "$ref" in
    -*|*'..'*|*'@{'*|*'\\'*|*' '*) return 1 ;;
  esac
  case "$ref" in
    *[!A-Za-z0-9._/-]*) return 1 ;;
  esac
  case "$ref" in
    */|*.|*.lock) return 1 ;;
  esac
  return 0
}

validate_repo_url() {
  local url="${1:-}"
  if printf '%s' "$url" | grep -Eq '^https://[^[:space:]@]+$'; then
    return 0
  fi
  if printf '%s' "$url" | grep -Eq '^git@[A-Za-z0-9._-]+:[^[:space:]]+$'; then
    return 0
  fi
  return 1
}

validate_sha() {
  printf '%s' "${1:-}" | grep -Eq '^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$'
}

validate_inputs() {
  [ -n "$REPO_URL" ] || fail_usage "--repo-url is required"
  [ -n "$JOB_NAME" ] || fail_usage "--job is required"
  [ -n "$BRANCH" ] || fail_usage "--branch is required"
  [ -n "$CREDENTIALS_ID" ] || fail_usage "--credentials-id is required"

  validate_repo_url "$REPO_URL" || fail_usage "--repo-url must be an https or git@host:path URL without userinfo"
  printf '%s' "$JOB_NAME" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' \
    || fail_usage "--job must be a single safe Jenkins job name"
  validate_branch_ref "$BRANCH" || fail_usage "--branch is not a valid git branch name"
  printf '%s' "$CREDENTIALS_ID" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' \
    || fail_usage "--credentials-id contains unsafe characters"
  validate_jenkinsfile_path "$JENKINSFILE_PATH" \
    || fail_usage "--jenkinsfile-path must be a safe relative repository path"
  printf '%s' "$VERIFY_COMMAND" | grep -Eq '^[A-Za-z0-9_./:=+-]+( [A-Za-z0-9_./:=+-]+)*$' \
    || fail_usage "--verify-command contains unsupported shell metacharacters"

  if [ -n "$VALIDATION_SHA" ]; then
    validate_sha "$VALIDATION_SHA" || fail_usage "--validation-sha must be a 40 or 64 character hex SHA"
  else
    need_command git
    local resolved
    resolved=$(GIT_TERMINAL_PROMPT=0 git ls-remote "$REPO_URL" "refs/heads/$BRANCH" 2>/dev/null \
      | awk 'NR == 1 { print $1 }')
    validate_sha "$resolved" || fail_usage "could not resolve an exact SHA for $BRANCH; pass --validation-sha"
    VALIDATION_SHA="$resolved"
  fi
}

validate_jenkinsfile_path() {
  local path="${1:-}"
  [ -n "$path" ] || return 1
  case "$path" in
    /*|*'//'*|*'\\'*|*' '*) return 1 ;;
  esac
  printf '%s' "$path" | grep -Eq '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$' || return 1
  case "/$path/" in
    *'/../'*|*'/./'*) return 1 ;;
  esac
  return 0
}

xml_escape() {
  printf '%s' "${1:-}" | sed \
    -e 's/&/\&amp;/g' \
    -e 's/</\&lt;/g' \
    -e 's/>/\&gt;/g' \
    -e 's/"/\&quot;/g' \
    -e "s/'/\&apos;/g"
}

render_job_xml() {
  local file="$1"
  local repo_xml branch_xml cred_xml path_xml verify_xml branch_xml
  repo_xml=$(xml_escape "$REPO_URL")
  branch_xml=$(xml_escape "*/$BRANCH")
  cred_xml=$(xml_escape "$CREDENTIALS_ID")
  path_xml=$(xml_escape "$JENKINSFILE_PATH")
  verify_xml=$(xml_escape "$VERIFY_COMMAND")
  local default_branch_xml
  default_branch_xml=$(xml_escape "$BRANCH")

  cat > "$file" <<XML
<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <actions/>
  <description>Onboarded Pipeline-from-SCM job (fg-147). Do not place credentials in this description.</description>
  <keepDependencies>false</keepDependencies>
  <properties>
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
        <hudson.model.StringParameterDefinition>
          <name>TICKET_ID</name>
          <description>Ticket identifier from the backend CI trigger.</description>
          <defaultValue></defaultValue>
          <trim>false</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.StringParameterDefinition>
          <name>GIT_SHA</name>
          <description>Exact reviewed/published commit SHA to check out.</description>
          <defaultValue></defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.StringParameterDefinition>
          <name>GIT_REF</name>
          <description>Published branch/ref used for diagnostics.</description>
          <defaultValue>${default_branch_xml}</defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.StringParameterDefinition>
          <name>BASE_BRANCH</name>
          <description>Base branch for the reviewed change.</description>
          <defaultValue>${default_branch_xml}</defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.StringParameterDefinition>
          <name>PR_URL</name>
          <description>Provider review/PR URL, when available.</description>
          <defaultValue></defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.StringParameterDefinition>
          <name>VERIFY_COMMAND</name>
          <description>Safe verification command hook.</description>
          <defaultValue>${verify_xml}</defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.BooleanParameterDefinition>
          <name>CI_SMOKE_FAIL</name>
          <description>Optional manual failure toggle for onboarding/drill validation.</description>
          <defaultValue>false</defaultValue>
        </hudson.model.BooleanParameterDefinition>
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>
  </properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps">
    <scm class="hudson.plugins.git.GitSCM" plugin="git">
      <configVersion>2</configVersion>
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>${repo_xml}</url>
          <credentialsId>${cred_xml}</credentialsId>
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
      <branches>
        <hudson.plugins.git.BranchSpec>
          <name>${branch_xml}</name>
        </hudson.plugins.git.BranchSpec>
      </branches>
      <doGenerateSubmoduleConfigurations>false</doGenerateSubmoduleConfigurations>
      <submoduleCfg class="empty-list"/>
      <extensions/>
    </hudson.plugins.git.GitSCM>
    <scriptPath>${path_xml}</scriptPath>
    <lightweight>true</lightweight>
  </definition>
  <triggers/>
  <disabled>false</disabled>
</flow-definition>
XML
  chmod 600 "$file"
}

curl_config_quote() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "$value"
}

curl_jenkins() {
  local auth
  auth="$(curl_config_quote "$JENKINS_USER:$JENKINS_TOKEN")"
  "$CURL_BIN" --config <(printf 'user = "%s"\n' "$auth") "$@"
}

sleep_ms() {
  local ms="$1"
  local seconds
  printf -v seconds '%d.%03d' $((ms / 1000)) $((ms % 1000))
  sleep "$seconds"
}

get_request() {
  local url="$1" body="$2" err="$3" code
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -b "$JAR" -c "$JAR" -o "$body" -w '%{http_code}' "$url" 2>"$err") || true
  printf '%s' "${code:-000}"
}

fetch_crumb() {
  local body="$WORK_DIR/crumb.json" err="$WORK_DIR/crumb.err" code
  CRUMB_FIELD=""
  CRUMB_VALUE=""
  : > "$JAR"
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -c "$JAR" -o "$body" -w '%{http_code}' \
    "$JENKINS_URL/crumbIssuer/api/json" 2>"$err") || true
  code="${code:-000}"
  if [ "$code" != "200" ]; then
    log_error "crumb request failed (HTTP $code): $(cat "$err" 2>/dev/null || true)"
    return 1
  fi
  CRUMB_FIELD=$("$JQ_BIN" -r '.crumbRequestField // empty' "$body" 2>/dev/null || true)
  CRUMB_VALUE=$("$JQ_BIN" -r '.crumb // empty' "$body" 2>/dev/null || true)
  if [ -z "$CRUMB_FIELD" ] || [ -z "$CRUMB_VALUE" ]; then
    log_error "crumb response did not contain field/value"
    return 1
  fi
  case "$CRUMB_FIELD" in
    *[!A-Za-z0-9_-]*|'') log_error "crumb field is invalid"; return 1 ;;
  esac
  return 0
}

job_exists() {
  local body="$WORK_DIR/exists.json" err="$WORK_DIR/exists.err" code
  code=$(get_request "$JENKINS_URL/job/$JOB_NAME/api/json" "$body" "$err")
  case "$code" in
    200) return 0 ;;
    404) return 1 ;;
    401|403) log_error "Jenkins job lookup rejected (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 2 ;;
    *) log_error "Jenkins job lookup failed (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 2 ;;
  esac
}

fetch_existing_config() {
  local file="$1" err="$WORK_DIR/config-get.err" code
  code=$(get_request "$JENKINS_URL/job/$JOB_NAME/config.xml" "$file" "$err")
  if [ "$code" != "200" ]; then
    log_error "could not read existing job config (HTTP $code): $(cat "$err" 2>/dev/null || true)"
    return 1
  fi
  return 0
}

is_pipeline_xml() {
  grep -Eq '<flow-definition([ >]|$)' "$1"
}

backup_existing_config() {
  [ -f "$WORK_DIR/existing.xml" ] || return 1
  if grep -Fq "$JENKINS_TOKEN" "$WORK_DIR/existing.xml" 2>/dev/null; then
    log_error "existing job config contains the Jenkins token; refusing to back it up"
    return 1
  fi
  mkdir -p "$BACKUP_DIR" || return 1
  chmod 700 "$BACKUP_DIR" 2>/dev/null || true
  BACKUP_FILE="$BACKUP_DIR/${JOB_NAME}.$(date -u +%Y%m%dT%H%M%SZ).$$.xml"
  cp "$WORK_DIR/existing.xml" "$BACKUP_FILE" || return 1
  chmod 600 "$BACKUP_FILE"
  log_info "$JOB_NAME: backed up existing config to $BACKUP_FILE"
}

post_xml() {
  local path="$1" xml_file="$2" label="$3" code
  local body="$WORK_DIR/post.body" err="$WORK_DIR/post.err"
  if [ -z "$CRUMB_FIELD" ] || [ -z "$CRUMB_VALUE" ]; then
    fetch_crumb || return 1
  fi
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -o "$body" -w '%{http_code}' -X POST \
    -b "$JAR" -c "$JAR" \
    -H "$CRUMB_FIELD: $CRUMB_VALUE" \
    -H 'Content-Type: application/xml' \
    --data-binary "@$xml_file" \
    "$JENKINS_URL$path" 2>"$err") || true
  code="${code:-000}"
  case "$code" in
    200|201|202|302) return 0 ;;
    401|403|404) log_error "$label rejected (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 1 ;;
    *) log_error "$label failed (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 1 ;;
  esac
}

post_action() {
  local path="$1" label="$2" code
  local body="$WORK_DIR/post.body" err="$WORK_DIR/post.err"
  if [ -z "$CRUMB_FIELD" ] || [ -z "$CRUMB_VALUE" ]; then
    fetch_crumb || return 1
  fi
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -o "$body" -w '%{http_code}' -X POST \
    -b "$JAR" -c "$JAR" \
    -H "$CRUMB_FIELD: $CRUMB_VALUE" \
    "$JENKINS_URL$path" 2>"$err") || true
  code="${code:-000}"
  case "$code" in
    200|201|202|204|302) return 0 ;;
    401|403|404) log_error "$label rejected (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 1 ;;
    *) log_error "$label failed (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 1 ;;
  esac
}

verify_parameters() {
  local body="$WORK_DIR/params.json" err="$WORK_DIR/params.err" code names required
  code=$(get_request \
    "$JENKINS_URL/job/$JOB_NAME/api/json?tree=property%5BparameterDefinitions%5Bname%5D%5D" \
    "$body" "$err")
  if [ "$code" != "200" ]; then
    log_error "$JOB_NAME: parameter verification failed (HTTP $code): $(cat "$err" 2>/dev/null || true)"
    return 1
  fi
  names=$("$JQ_BIN" -r '.property[]?.parameterDefinitions[]?.name // empty' "$body" 2>/dev/null || true)
  for required in TICKET_ID GIT_SHA GIT_REF BASE_BRANCH PR_URL; do
    if ! printf '%s\n' "$names" | grep -Fxq "$required"; then
      log_error "$JOB_NAME: job is missing required CI parameter $required"
      return 1
    fi
  done
  log_info "$JOB_NAME: verified fixed CI parameters (TICKET_ID, GIT_SHA, GIT_REF, BASE_BRANCH, PR_URL)"
  return 0
}

run_validation_build() {
  local headers="$WORK_DIR/build.headers" body="$WORK_DIR/build.body" err="$WORK_DIR/build.err"
  local code location queue_id deadline build_number queue_body queue_code
  local build_body build_code building result
  local -a form_args=()
  if [ -z "$CRUMB_FIELD" ] || [ -z "$CRUMB_VALUE" ]; then
    fetch_crumb || return 1
  fi
  form_args+=(--data-urlencode "TICKET_ID=")
  form_args+=(--data-urlencode "GIT_SHA=$VALIDATION_SHA")
  form_args+=(--data-urlencode "GIT_REF=$BRANCH")
  form_args+=(--data-urlencode "BASE_BRANCH=$BRANCH")
  form_args+=(--data-urlencode "PR_URL=")
  form_args+=(--data-urlencode "CI_SMOKE_FAIL=false")
  form_args+=(--data-urlencode "VERIFY_COMMAND=$VERIFY_COMMAND")

  : > "$headers"
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -D "$headers" -o "$body" -w '%{http_code}' -X POST \
    -b "$JAR" -c "$JAR" \
    -H "$CRUMB_FIELD: $CRUMB_VALUE" \
    -H 'Content-Type: application/x-www-form-urlencoded' \
    "${form_args[@]}" \
    "$JENKINS_URL/job/$JOB_NAME/buildWithParameters" 2>"$err") || true
  code="${code:-000}"
  case "$code" in
    200|201|202|302) ;;
    401|403|404) log_error "$JOB_NAME: validation build trigger rejected (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 1 ;;
    *) log_error "$JOB_NAME: validation build trigger failed (HTTP $code): $(cat "$err" 2>/dev/null || true)"; return 1 ;;
  esac
  location=$(awk 'tolower($1) == "location:" { print $2 }' "$headers" | tr -d '\r' | tail -n 1)
  queue_id=$(printf '%s' "$location" | sed -n 's#.*/queue/item/\([0-9][0-9]*\)/\{0,1\}$#\1#p')
  if [ -z "$queue_id" ]; then
    log_error "$JOB_NAME: validation build trigger returned no queue item location"
    return 1
  fi

  deadline=$(( $(date +%s) + BUILD_TIMEOUT_SECONDS ))
  build_number=""
  while [ "$(date +%s)" -lt "$deadline" ]; do
    queue_code=$(get_request "$JENKINS_URL/queue/item/$queue_id/api/json" "$WORK_DIR/queue.json" "$WORK_DIR/queue.err")
    if [ "$queue_code" = "200" ]; then
      if "$JQ_BIN" -e '.cancelled == true' "$WORK_DIR/queue.json" >/dev/null 2>&1; then
        log_error "$JOB_NAME: validation build queue item $queue_id was cancelled"
        return 1
      fi
      build_number=$("$JQ_BIN" -r '.executable.number // empty' "$WORK_DIR/queue.json" 2>/dev/null || true)
      if [[ "$build_number" =~ ^[0-9]+$ ]]; then
        break
      fi
    elif [ "$queue_code" = "401" ] || [ "$queue_code" = "403" ]; then
      log_error "$JOB_NAME: queue lookup rejected (HTTP $queue_code)"
      return 1
    fi
    sleep_ms "$POLL_MS"
  done
  if [ -z "$build_number" ]; then
    log_error "$JOB_NAME: validation build did not start within ${BUILD_TIMEOUT_SECONDS}s"
    return 1
  fi

  while [ "$(date +%s)" -lt "$deadline" ]; do
    build_body="$WORK_DIR/build-status.json"
    build_code=$(get_request "$JENKINS_URL/job/$JOB_NAME/$build_number/api/json" "$build_body" "$WORK_DIR/build-status.err")
    if [ "$build_code" = "200" ]; then
      building=$("$JQ_BIN" -r '.building // empty' "$build_body" 2>/dev/null || true)
      result=$("$JQ_BIN" -r '.result // empty' "$build_body" 2>/dev/null || true)
      if [ "$building" = "false" ] || { [ -z "$building" ] && [ -n "$result" ]; }; then
        result=$(printf '%s' "$result" | tr '[:lower:]' '[:upper:]')
        if [ "$result" = "SUCCESS" ]; then
          log_info "$JOB_NAME: validation build #$build_number succeeded for $VALIDATION_SHA"
          return 0
        fi
        log_error "$JOB_NAME: validation build #$build_number finished with ${result:-UNKNOWN} for $VALIDATION_SHA"
        return 1
      fi
    elif [ "$build_code" = "401" ] || [ "$build_code" = "403" ]; then
      log_error "$JOB_NAME: validation build status rejected (HTTP $build_code)"
      return 1
    fi
    sleep_ms "$POLL_MS"
  done
  log_error "$JOB_NAME: validation build #$build_number timed out after ${BUILD_TIMEOUT_SECONDS}s"
  return 1
}

restore_update_backup() {
  [ -n "$BACKUP_FILE" ] && [ -f "$BACKUP_FILE" ] || return 1
  post_xml "/job/$JOB_NAME/config.xml" "$BACKUP_FILE" "$JOB_NAME: restore config"
}

restore_recreated_job() {
  [ -n "$BACKUP_FILE" ] && [ -f "$BACKUP_FILE" ] || return 1
  post_action "/job/$JOB_NAME/doDelete" "$JOB_NAME: cleanup recreated job" || true
  post_xml "/createItem?name=$JOB_NAME" "$BACKUP_FILE" "$JOB_NAME: restore recreated job"
}

revalidate_or_rollback() {
  local restore_mode="$1"
  if verify_parameters && run_validation_build; then
    return 0
  fi
  if [ -n "$BACKUP_FILE" ] && [ -f "$BACKUP_FILE" ]; then
    log_warn "$JOB_NAME: validation failed; restoring backup $BACKUP_FILE"
    if [ "$restore_mode" = "recreate" ]; then
      if restore_recreated_job; then
        log_info "$JOB_NAME: restored previous job config from backup"
      else
        log_error "$JOB_NAME: automatic restore failed; restore manually from $BACKUP_FILE"
      fi
    else
      if restore_update_backup; then
        log_info "$JOB_NAME: restored previous job config from backup"
      else
        log_error "$JOB_NAME: automatic restore failed; restore manually from $BACKUP_FILE"
      fi
    fi
  fi
  return 1
}

main() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --repo-url) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--repo-url requires a value"; REPO_URL="$2"; shift 2 ;;
      --repo-url=*) REPO_URL="${1#*=}"; shift ;;
      --job) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--job requires a value"; JOB_NAME="$2"; shift 2 ;;
      --job=*) JOB_NAME="${1#*=}"; shift ;;
      --branch) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--branch requires a value"; BRANCH="$2"; shift 2 ;;
      --branch=*) BRANCH="${1#*=}"; shift ;;
      --credentials-id) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--credentials-id requires a value"; CREDENTIALS_ID="$2"; shift 2 ;;
      --credentials-id=*) CREDENTIALS_ID="${1#*=}"; shift ;;
      --jenkinsfile-path) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--jenkinsfile-path requires a value"; JENKINSFILE_PATH="$2"; shift 2 ;;
      --jenkinsfile-path=*) JENKINSFILE_PATH="${1#*=}"; shift ;;
      --verify-command) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--verify-command requires a value"; VERIFY_COMMAND="$2"; shift 2 ;;
      --verify-command=*) VERIFY_COMMAND="${1#*=}"; shift ;;
      --validation-sha) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--validation-sha requires a value"; VALIDATION_SHA="$2"; shift 2 ;;
      --validation-sha=*) VALIDATION_SHA="${1#*=}"; shift ;;
      --env-file) [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--env-file requires a value"; ENV_FILE="$2"; shift 2 ;;
      --env-file=*) ENV_FILE="${1#*=}"; shift ;;
      --dry-run) DRY_RUN=1; shift ;;
      --force-recreate) FORCE_RECREATE=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) fail_usage "unknown argument: $1" ;;
    esac
  done

  require_deps
  validate_settings
  load_env_file
  validate_inputs

  WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/jenkins-onboard.XXXXXX")
  trap 'rm -rf "$WORK_DIR"' EXIT
  JAR="$WORK_DIR/cookies.jar"
  : > "$JAR"
  chmod 600 "$JAR"
  local desired="$WORK_DIR/desired.xml"
  local existing="$WORK_DIR/existing.xml"
  render_job_xml "$desired"

  local exists_rc=0
  job_exists || exists_rc=$?
  if [ "$exists_rc" -eq 2 ]; then
    exit 1
  fi
  JOB_EXISTS=0
  [ "$exists_rc" -eq 0 ] && JOB_EXISTS=1

  local pipeline=0 same=0 action="create"
  if [ "$JOB_EXISTS" -eq 1 ]; then
    fetch_existing_config "$existing" || exit 1
    if is_pipeline_xml "$existing"; then pipeline=1; fi
    if [ "$pipeline" -eq 1 ] && cmp -s "$existing" "$desired"; then same=1; fi
    if [ "$pipeline" -eq 0 ]; then
      action="nonpipeline"
    elif [ "$FORCE_RECREATE" -eq 1 ]; then
      action="recreate"
    elif [ "$same" -eq 1 ]; then
      action="none"
    else
      action="update"
    fi
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    if [ "$JOB_EXISTS" -eq 0 ]; then
      log_info "dry-run: would create Pipeline job $JOB_NAME for $REPO_URL (branch $BRANCH, validation SHA $VALIDATION_SHA)"
      exit 0
    fi
    if [ "$action" = "nonpipeline" ] && [ "$FORCE_RECREATE" -eq 0 ]; then
      log_error "existing job $JOB_NAME is not a Pipeline job; rerun with --force-recreate"
      exit 1
    fi
    case "$action" in
      none) log_info "dry-run: job $JOB_NAME is already up to date" ;;
      update) log_info "dry-run: would update Pipeline job $JOB_NAME (backup existing config first)" ;;
      recreate) log_info "dry-run: would force-recreate Pipeline job $JOB_NAME after backup" ;;
      nonpipeline) log_info "dry-run: would force-recreate non-Pipeline job $JOB_NAME after backup" ;;
    esac
    exit 0
  fi

  if [ "$JOB_EXISTS" -eq 0 ]; then
    log_info "$JOB_NAME: creating Pipeline-from-SCM job for $REPO_URL (branch $BRANCH)"
    post_xml "/createItem?name=$JOB_NAME" "$desired" "$JOB_NAME: create job" || exit 1
    if ! revalidate_or_rollback create; then
      exit 1
    fi
    log_info "$JOB_NAME: onboarding complete"
    exit 0
  fi

  # Existing job: always back up before any mutation or force-recreate refusal.
  if [ "$action" != "none" ]; then
    backup_existing_config || exit 1
  fi
  if [ "$action" = "nonpipeline" ] && [ "$FORCE_RECREATE" -eq 0 ]; then
    log_error "existing job $JOB_NAME is not a Pipeline job; backup at $BACKUP_FILE; rerun with --force-recreate to replace it"
    exit 1
  fi
  if [ "$action" = "update" ]; then
    log_info "$JOB_NAME: updating Pipeline job config (backup: $BACKUP_FILE)"
    if ! post_xml "/job/$JOB_NAME/config.xml" "$desired" "$JOB_NAME: update config"; then
      log_error "$JOB_NAME: update failed; previous config remains restorable from $BACKUP_FILE"
      exit 1
    fi
    if ! revalidate_or_rollback update; then
      exit 1
    fi
    log_info "$JOB_NAME: onboarding complete"
    exit 0
  fi
  if [ "$action" = "recreate" ] || [ "$action" = "nonpipeline" ]; then
    log_info "$JOB_NAME: force-recreating Pipeline job (backup: $BACKUP_FILE)"
    post_action "/job/$JOB_NAME/doDelete" "$JOB_NAME: delete old job" || exit 1
    if ! post_xml "/createItem?name=$JOB_NAME" "$desired" "$JOB_NAME: create job"; then
      log_error "$JOB_NAME: recreate failed; restoring previous job from $BACKUP_FILE"
      restore_recreated_job || log_error "$JOB_NAME: restore failed; restore manually from $BACKUP_FILE"
      exit 1
    fi
    if ! revalidate_or_rollback recreate; then
      exit 1
    fi
    log_info "$JOB_NAME: onboarding complete"
    exit 0
  fi
  if [ "$action" = "none" ]; then
    log_info "$JOB_NAME: job config is already up to date"
    if ! verify_parameters || ! run_validation_build; then
      exit 1
    fi
    log_info "$JOB_NAME: onboarding complete"
    exit 0
  fi
}

main "$@"
