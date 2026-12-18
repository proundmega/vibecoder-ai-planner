#!/usr/bin/env bash
# Config-driven local Jenkins refresh for repositories that cannot receive
# inbound GitHub webhooks (for example a LAN Jenkins with no public IP).
#
# Polls each configured repository through `gh api`, triggers the configured
# Jenkins job once per unseen head SHA, and keeps bounded local state/logs.
# Outbound only: this script never opens a listener or exposes credentials.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_CONFIG="${JENKINS_REFRESH_CONFIG:-$HOME/.config/opencode/jenkins-projects.conf}"
DEFAULT_ENV_FILE="${JENKINS_ENV_FILE:-$HOME/.config/opencode/jenkins.env}"
STATE_DIR_DEFAULT="${JENKINS_REFRESH_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-jenkins-refresh}"

CURL_BIN="${CURL_BIN:-curl}"
GH_BIN="${GH_BIN:-gh}"
JQ_BIN="${JQ_BIN:-jq}"
FLOCK_BIN="${FLOCK_BIN:-flock}"

CONFIG_FILE="$DEFAULT_CONFIG"
ENV_FILE="$DEFAULT_ENV_FILE"
DRY_RUN=0
CHECK_ONLY=0

STATE_DIR="$STATE_DIR_DEFAULT"
STATE_MAX_LINES="${JENKINS_REFRESH_STATE_MAX_LINES:-500}"
MAX_PRS="${JENKINS_REFRESH_MAX_PRS:-20}"
MAX_BUILDS="${JENKINS_REFRESH_MAX_BUILDS:-40}"
RETRY_ATTEMPTS="${JENKINS_REFRESH_RETRY_ATTEMPTS:-3}"
RETRY_BASE_MS="${JENKINS_REFRESH_RETRY_BASE_MS:-1000}"
RETRY_MAX_MS="${JENKINS_REFRESH_RETRY_MAX_MS:-30000}"
CONNECT_TIMEOUT="${JENKINS_REFRESH_CONNECT_TIMEOUT_SECONDS:-5}"
MAX_TIME="${JENKINS_REFRESH_MAX_TIME_SECONDS:-20}"
LOG_FILE="${JENKINS_REFRESH_LOG_FILE:-}"
LOG_MAX_BYTES="${JENKINS_REFRESH_LOG_MAX_BYTES:-1048576}"
LOG_LINE_MAX=1000

JENKINS_URL="${JENKINS_URL:-}"
JENKINS_USER="${JENKINS_USER:-}"
JENKINS_TOKEN="${JENKINS_TOKEN:-}"
CRUMB_FIELD=""
CRUMB_VALUE=""
CRUMB_READY=0
CRUMB_JAR=""

WORK_DIR=""
STATUS=0

usage() {
  cat <<'EOF'
Usage: scripts/jenkins/refresh-projects.sh [options]

Options:
  --config <file>    Project config (default: $JENKINS_REFRESH_CONFIG or
                     ~/.config/opencode/jenkins-projects.conf)
  --env-file <file>  Private Jenkins env file, mode 0600/0400
                     (default: $JENKINS_ENV_FILE or ~/.config/opencode/jenkins.env)
  --dry-run          Poll and report decisions without triggering Jenkins
  --check            Validate local prerequisites/config/Jenkins crumb and exit
  -h, --help         Show this help

The script is outbound-only. It needs curl, jq, gh, flock and awk. Credentials
are read from the private env file; the Jenkins token is never placed in argv,
logs or state.
EOF
}

log_to_file() {
  local line="$1"
  [ -n "$LOG_FILE" ] || return 0
  local max="$LOG_MAX_BYTES"
  if [ -f "$LOG_FILE" ]; then
    local size
    size=$(wc -c < "$LOG_FILE" 2>/dev/null | tr -d ' ')
    if [ "${size:-0}" -ge "$max" ] 2>/dev/null; then
      mv -f "$LOG_FILE" "${LOG_FILE}.1" 2>/dev/null || true
    fi
  fi
  mkdir -p "$(dirname -- "$LOG_FILE")" 2>/dev/null || true
  printf '%s\n' "$line" >> "$LOG_FILE" 2>/dev/null || true
}

redact_text() {
  local text="${1:-}"
  local secret
  for secret in "${JENKINS_TOKEN:-}" "${GH_TOKEN:-}" "${GITHUB_TOKEN:-}"; do
    [ -n "$secret" ] || continue
    text="${text//"$secret"/[REDACTED]}"
  done
  printf '%s' "$text" | sed -E 's#(https?://)[^/@[:space:]]+@#\1[REDACTED]@#g'
}

emit_log() {
  local level="$1" stream="$2" message="$3"
  local clean
  clean="$(redact_text "$message")"
  if [ "${#clean}" -gt "$LOG_LINE_MAX" ]; then
    clean="${clean:0:$LOG_LINE_MAX}...[truncated]"
  fi
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $level $clean"
  if [ "$stream" = "2" ]; then
    printf '%s\n' "$line" >&2
  else
    printf '%s\n' "$line"
  fi
  log_to_file "$line"
}

log_info() { emit_log INFO 1 "$*"; }
log_warn() { emit_log WARN 2 "$*"; }
log_error() { emit_log ERROR 2 "$*"; }

fail_usage() {
  log_error "$*"
  exit 2
}

need_command() {
  command -v "$1" >/dev/null 2>&1 || fail_usage "missing required command: $1"
}

require_deps() {
  need_command "$CURL_BIN"
  need_command "$GH_BIN"
  need_command "$JQ_BIN"
  need_command "$FLOCK_BIN"
  need_command awk
  need_command sed
  need_command mktemp
  need_command chmod
  need_command mv
  need_command date
}

validate_positive_int() {
  local name="$1" value="$2" min="$3" max="$4"
  case "$value" in
    ''|*[!0-9]*) fail_usage "$name must be an integer between $min and $max" ;;
  esac
  if [ "$value" -lt "$min" ] || [ "$value" -gt "$max" ]; then
    fail_usage "$name must be an integer between $min and $max"
  fi
}

validate_settings() {
  validate_positive_int JENKINS_REFRESH_STATE_MAX_LINES "$STATE_MAX_LINES" 1 100000
  validate_positive_int JENKINS_REFRESH_MAX_PRS "$MAX_PRS" 1 100
  validate_positive_int JENKINS_REFRESH_MAX_BUILDS "$MAX_BUILDS" 1 200
  validate_positive_int JENKINS_REFRESH_RETRY_ATTEMPTS "$RETRY_ATTEMPTS" 1 10
  validate_positive_int JENKINS_REFRESH_RETRY_BASE_MS "$RETRY_BASE_MS" 0 600000
  validate_positive_int JENKINS_REFRESH_RETRY_MAX_MS "$RETRY_MAX_MS" 0 3600000
  validate_positive_int JENKINS_REFRESH_CONNECT_TIMEOUT_SECONDS "$CONNECT_TIMEOUT" 1 300
  validate_positive_int JENKINS_REFRESH_MAX_TIME_SECONDS "$MAX_TIME" 1 3600
  validate_positive_int JENKINS_REFRESH_LOG_MAX_BYTES "$LOG_MAX_BYTES" 1 104857600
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

validate_sha() {
  printf '%s' "${1:-}" | grep -Eq '^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$'
}

validate_pr_url() {
  local url="${1:-}"
  [ -z "$url" ] && return 0
  printf '%s' "$url" | grep -Eq '^https://[^[:space:]@]+$'
}

validate_name() {
  printf '%s' "${1:-}" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
}

validate_job_root() {
  printf '%s' "${1:-}" | grep -Eq '^job/[A-Za-z0-9][A-Za-z0-9._-]*(/job/[A-Za-z0-9][A-Za-z0-9._-]*)*$'
}

validate_param_name() {
  printf '%s' "${1:-}" | grep -Eq '^[A-Za-z_][A-Za-z0-9_]*$'
}

validate_fixed_params() {
  local raw="${1:-}" item key
  [ -z "$raw" ] && return 0
  local old_ifs="$IFS"
  IFS=';'
  for item in $raw; do
    IFS="$old_ifs"
    [ -n "$item" ] || return 1
    case "$item" in
      *=*) ;;
      *) return 1 ;;
    esac
    key="${item%%=*}"
    validate_param_name "$key" || return 1
    case "$item" in
      *$'\n'*|*$'\r'*) return 1 ;;
    esac
  done
  IFS="$old_ifs"
  return 0
}

validate_config_file() {
  [ -f "$CONFIG_FILE" ] || fail_usage "project config not found: $CONFIG_FILE"
  local line name repo job base ticket_param job_root fixed_params
  local line_no=0 saw_row=0
  while IFS= read -r line || [ -n "$line" ]; do
    line_no=$((line_no + 1))
    line="${line%$'\r'}"
    case "$line" in
      ''|\#*) continue ;;
    esac
    IFS='|' read -r name repo job base ticket_param job_root fixed_params <<< "$line"
    validate_name "$name" || fail_usage "config line $line_no: invalid project name"
    printf '%s' "$repo" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*$' \
      || fail_usage "config line $line_no: invalid repo (expected owner/repo)"
    validate_name "$job" || fail_usage "config line $line_no: invalid job name"
    validate_branch_ref "$base" || fail_usage "config line $line_no: invalid base branch"
    if [ -n "$ticket_param" ] && [ "$ticket_param" != "-" ]; then
      validate_param_name "$ticket_param" || fail_usage "config line $line_no: invalid ticket parameter"
    fi
    if [ -z "$job_root" ]; then
      job_root="job/$job"
    fi
    validate_job_root "$job_root" || fail_usage "config line $line_no: invalid jobRoot"
    validate_fixed_params "$fixed_params" || fail_usage "config line $line_no: invalid fixed parameters"
    saw_row=1
  done < "$CONFIG_FILE"
  [ "$saw_row" -eq 1 ] || fail_usage "project config has no rows: $CONFIG_FILE"
}

curl_config_quote() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "$value"
}

# Pass Jenkins auth through a private curl config file descriptor so the token
# never appears in curl argv. The process-substitution fd is closed with curl.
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

retry_delay_ms() {
  local attempt="$1"
  local delay="$RETRY_BASE_MS"
  local i=1
  while [ "$i" -lt "$attempt" ]; do
    delay=$((delay * 2))
    i=$((i + 1))
  done
  if [ "$delay" -gt "$RETRY_MAX_MS" ]; then
    delay="$RETRY_MAX_MS"
  fi
  printf '%s' "$delay"
}

fetch_crumb() {
  local jar="$1"
  local body="$WORK_DIR/crumb.json" err="$WORK_DIR/crumb.err" code
  CRUMB_FIELD=""
  CRUMB_VALUE=""
  CRUMB_READY=0
  CRUMB_JAR=""
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -c "$jar" -o "$body" -w '%{http_code}' \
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
  CRUMB_READY=1
  CRUMB_JAR="$jar"
  return 0
}

fetch_seen_builds() {
  local job_root="$1"
  local body="$WORK_DIR/builds.json" err="$WORK_DIR/builds.err" code tree encoded_tree
  tree="builds[number,actions[parameters[name,value]]]{0,$MAX_BUILDS}"
  encoded_tree=$("$JQ_BIN" -rn --arg v "$tree" '$v|@uri')
  code=$(curl_jenkins -gsS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -o "$body" -w '%{http_code}' \
    "$JENKINS_URL/$job_root/api/json?tree=$encoded_tree" 2>"$err") || true
  code="${code:-000}"
  case "$code" in
    200)
      "$JQ_BIN" -r '.builds[]? | .actions[]? | .parameters[]? | select(.name == "GIT_SHA") | .value // empty' \
        "$body" 2>/dev/null || true
      ;;
    404)
      log_error "Jenkins job not found: $JENKINS_URL/$job_root"
      return 1
      ;;
    401|403)
      log_error "Jenkins build list rejected (HTTP $code): $(cat "$err" 2>/dev/null || true)"
      return 1
      ;;
    *)
      log_error "Jenkins build list failed (HTTP $code): $(cat "$err" 2>/dev/null || true)"
      return 1
      ;;
  esac
}

state_has_sha() {
  local file="$1" sha="$2"
  [ -f "$file" ] || return 1
  awk -v s="$sha" '$1 == s { found = 1 } END { exit found ? 0 : 1 }' "$file"
}

seen_builds_has_sha() {
  local seen="$1" sha="$2"
  [ -n "$seen" ] || return 1
  printf '%s\n' "$seen" | awk -v s="$sha" '$0 == s { found = 1 } END { exit found ? 0 : 1 }'
}

record_state() {
  local file="$1" sha="$2" tmp
  mkdir -p "$(dirname -- "$file")" || return 1
  chmod 700 "$(dirname -- "$file")" 2>/dev/null || true
  tmp=$(mktemp "${file}.tmp.XXXXXX") || return 1
  {
    if [ -f "$file" ]; then
      cat "$file"
    fi
    printf '%s %s\n' "$sha" "$(date +%s)"
  } | tail -n "$STATE_MAX_LINES" > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$file"
}

trigger_candidate() {
  local name="$1" job_root="$2" ticket_param="$3" fixed_params="$4" jar="$5"
  local sha="$6" ref="$7" base="$8" pr_url="$9"
  local body="$WORK_DIR/trigger.body" err="$WORK_DIR/trigger.err"
  local attempt=1 code normalized
  local -a form_args=()
  [ -n "$ticket_param" ] && [ "$ticket_param" != "-" ] \
    && form_args+=(--data-urlencode "$ticket_param=")
  form_args+=(--data-urlencode "GIT_SHA=$sha")
  form_args+=(--data-urlencode "GIT_REF=$ref")
  form_args+=(--data-urlencode "BASE_BRANCH=$base")
  form_args+=(--data-urlencode "PR_URL=$pr_url")
  if [ -n "$fixed_params" ]; then
    local old_ifs="$IFS" item
    IFS=';'
    for item in $fixed_params; do
      IFS="$old_ifs"
      [ -n "$item" ] && form_args+=(--data-urlencode "$item")
    done
    IFS="$old_ifs"
  fi

  while :; do
    : > "$body"
    : > "$err"
    code=$(curl_jenkins -sS \
      --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
      -o "$body" -w '%{http_code}' \
      -X POST -b "$jar" -c "$jar" \
      -H "$CRUMB_FIELD: $CRUMB_VALUE" \
      -H 'Content-Type: application/x-www-form-urlencoded' \
      "${form_args[@]}" \
      "$JENKINS_URL/$job_root/buildWithParameters" 2>"$err") || true
    code="${code:-000}"
    case "$code" in
      200|201|302)
        log_info "$name: triggered Jenkins for $sha ($ref)"
        return 0
        ;;
      409)
        log_info "$name: Jenkins reports build already queued/running for $sha (409); skipping"
        return 0
        ;;
      401|403|404)
        log_error "$name: Jenkins rejected trigger for $sha (HTTP $code): $(cat "$err" 2>/dev/null || true)"
        return 1
        ;;
      5??|000)
        if [ "$attempt" -ge "$RETRY_ATTEMPTS" ]; then
          log_error "$name: Jenkins trigger failed for $sha after $attempt attempt(s) (HTTP $code): $(cat "$err" 2>/dev/null || true)"
          return 1
        fi
        local delay
        delay=$(retry_delay_ms "$attempt")
        log_warn "$name: Jenkins trigger HTTP $code for $sha; retrying in ${delay}ms"
        sleep_ms "$delay"
        attempt=$((attempt + 1))
        ;;
      *)
        log_error "$name: Jenkins trigger failed for $sha (HTTP $code): $(cat "$err" 2>/dev/null || true)"
        return 1
        ;;
    esac
  done
}

apply_candidate() {
  local name="$1" job_root="$2" ticket_param="$3" fixed_params="$4" jar="$5"
  local seen_builds="$6" state_file="$7"
  local sha="$8" ref="$9" base="${10}" pr_url="${11}"

  if ! validate_sha "$sha"; then
    log_warn "$name: skipping candidate with invalid head SHA"
    return 0
  fi
  if ! validate_branch_ref "$ref"; then
    log_warn "$name: skipping candidate $sha with invalid git ref"
    return 0
  fi
  if [ -z "$base" ]; then
    log_warn "$name: skipping candidate $sha with missing base branch"
    return 0
  fi
  if ! validate_branch_ref "$base"; then
    log_warn "$name: skipping candidate $sha with invalid base branch"
    return 0
  fi
  if ! validate_pr_url "$pr_url"; then
    log_warn "$name: skipping candidate $sha with invalid PR URL"
    return 0
  fi

  if state_has_sha "$state_file" "$sha"; then
    log_info "$name: skip $sha (already in state)"
    return 0
  fi
  if seen_builds_has_sha "$seen_builds" "$sha"; then
    log_info "$name: skip $sha (Jenkins already has a build for this SHA)"
    return 0
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    log_info "$name: dry-run would trigger $sha ($ref -> $base)"
    return 0
  fi

  if [ "$CRUMB_READY" -eq 0 ] || [ "$CRUMB_JAR" != "$jar" ]; then
    fetch_crumb "$jar" || return 1
  fi
  if trigger_candidate "$name" "$job_root" "$ticket_param" "$fixed_params" "$jar" \
      "$sha" "$ref" "$base" "$pr_url"; then
    record_state "$state_file" "$sha" || {
      log_error "$name: could not update state file"
      return 1
    }
    return 0
  fi
  return 1
}

collect_candidates() {
  local repo="$1" base_branch="$2"
  local base_sha pr_rows candidate_rows
  base_sha=$("$GH_BIN" api "repos/$repo/commits/$base_branch" --jq '.sha' 2>/dev/null || true)
  if [ -n "$base_sha" ]; then
    printf '%s\t%s\t%s\t\n' "$base_sha" "$base_branch" "$base_branch"
  else
    log_warn "could not resolve base branch head for $repo@$base_branch"
  fi
  pr_rows=$("$GH_BIN" api "repos/$repo/pulls?state=open&per_page=$MAX_PRS" \
    --jq '.[] | [.head.sha, .head.ref, .base.ref, .html_url] | @tsv' 2>/dev/null || true)
  if [ -n "$pr_rows" ]; then
    printf '%s\n' "$pr_rows"
  fi
}

process_project_locked() {
  local name="$1" repo="$2" job="$3" base_branch="$4"
  local ticket_param="$5" job_root="$6" fixed_params="$7"
  local state_file="$STATE_DIR/$name.state"
  local jar="$WORK_DIR/$name.cookies"
  local seen_builds="" candidates

  # Each project has its own cookie jar; never reuse another project's crumb.
  CRUMB_FIELD=""
  CRUMB_VALUE=""
  CRUMB_READY=0
  CRUMB_JAR=""
  job_root="${job_root:-job/$job}"
  log_info "$name: checking $repo (job $job_root, base $base_branch)"

  seen_builds=$(fetch_seen_builds "$job_root") || return 1
  candidates=$(collect_candidates "$repo" "$base_branch")
  if [ -z "$candidates" ]; then
    log_info "$name: no candidates found"
    return 0
  fi

  local sha ref base pr_url project_status=0
  while IFS=$'\t' read -r sha ref base pr_url; do
    [ -n "$sha" ] || continue
    if [ -z "$pr_url" ] && [ "$ref" = "$base_branch" ]; then
      pr_url=""
    fi
    if ! apply_candidate "$name" "$job_root" "$ticket_param" "$fixed_params" \
        "$jar" "$seen_builds" "$state_file" "$sha" "$ref" "${base:-$base_branch}" "$pr_url"; then
      project_status=1
    fi
  done <<< "$candidates"
  return "$project_status"
}

process_project() {
  local name="$1" repo="$2" job="$3" base_branch="$4"
  local ticket_param="$5" job_root="$6" fixed_params="$7"
  local lock_file="$STATE_DIR/locks/$name.lock"

  mkdir -p "$STATE_DIR/locks" || return 1
  chmod 700 "$STATE_DIR" "$STATE_DIR/locks" 2>/dev/null || true
  (
    "$FLOCK_BIN" -n 9 || {
      log_info "$name: refresh already running (lock held); skipping"
      exit 0
    }
    process_project_locked "$name" "$repo" "$job" "$base_branch" \
      "$ticket_param" "$job_root" "$fixed_params"
  ) 9>"$lock_file"
}

run_refresh() {
  local line name repo job base ticket_param job_root fixed_params
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|\#*) continue ;;
    esac
    IFS='|' read -r name repo job base ticket_param job_root fixed_params <<< "$line"
    if [ -n "$ticket_param" ] && [ "$ticket_param" = "-" ]; then
      ticket_param=""
    fi
    if ! process_project "$name" "$repo" "$job" "$base" "$ticket_param" \
        "$job_root" "$fixed_params"; then
      STATUS=1
    fi
  done < "$CONFIG_FILE"
}

main() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --config)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--config requires a file"
        CONFIG_FILE="$2"; shift 2 ;;
      --config=*) CONFIG_FILE="${1#*=}"; shift ;;
      --env-file)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--env-file requires a file"
        ENV_FILE="$2"; shift 2 ;;
      --env-file=*) ENV_FILE="${1#*=}"; shift ;;
      --dry-run) DRY_RUN=1; shift ;;
      --check) CHECK_ONLY=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) fail_usage "unknown argument: $1" ;;
    esac
  done

  require_deps
  validate_settings
  load_env_file
  validate_config_file

  if [ "$CHECK_ONLY" -eq 1 ]; then
    WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/jenkins-refresh-check.XXXXXX")
    trap 'rm -rf "$WORK_DIR"' EXIT
    fetch_crumb "$WORK_DIR/check.cookies" || exit 1
    log_info "check passed: dependencies, config and Jenkins crumb are valid"
    exit 0
  fi

  mkdir -p "$STATE_DIR" || fail_usage "could not create state directory: $STATE_DIR"
  chmod 700 "$STATE_DIR" 2>/dev/null || true
  WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/jenkins-refresh.XXXXXX")
  trap 'rm -rf "$WORK_DIR"' EXIT
  run_refresh
  exit "$STATUS"
}

main "$@"
