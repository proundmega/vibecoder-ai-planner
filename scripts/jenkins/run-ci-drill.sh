#!/usr/bin/env bash
# Disposable live Jenkins failure/fix drill driver (fg-149).
#
# Prepares a disposable Jenkins job to fail deterministically (CI_SMOKE_FAIL
# default true), restores/cleans it up, and verifies exact-SHA backend gate and
# bounded/redacted failure-log evidence. Prints only IDs/hashes/counts; secrets
# are read from a private mode-0600 env file and never enter argv/output/state.
set -euo pipefail
umask 077

ENV_FILE="${CI_DRILL_ENV_FILE:-${JENKINS_ENV_FILE:-$HOME/.config/opencode/jenkins.env}}"
BACKUP_DIR="${CI_DRILL_BACKUP_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-ci-drill/backups}"
STATE_DIR="${CI_DRILL_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-ci-drill/state}"
CONNECT_TIMEOUT="${CI_DRILL_CONNECT_TIMEOUT_SECONDS:-5}"
MAX_TIME="${CI_DRILL_MAX_TIME_SECONDS:-20}"
LOG_LIMIT="${CI_DRILL_LOG_LIMIT:-4096}"

CURL_BIN="${CURL_BIN:-curl}"
JQ_BIN="${JQ_BIN:-jq}"

JENKINS_URL="${JENKINS_URL:-}"
JENKINS_USER="${JENKINS_USER:-}"
JENKINS_TOKEN="${JENKINS_TOKEN:-}"
BACKEND_URL="${BACKEND_URL:-}"
BACKEND_TOKEN="${BACKEND_TOKEN:-}"

ALLOW_DISPOSABLE=0
DRY_RUN=0
PHASE=""
PROJECT_ID=""
TICKET_ID=""
REPO=""
JOB=""
SOURCE_JOB=""
EXPECTED_SHA=""
CHECK_NAME=""

ALLOWED_PROJECT_IDS="${CI_DRILL_ALLOWED_PROJECT_IDS:-}"
ALLOWED_REPOS="${CI_DRILL_ALLOWED_REPOS:-}"
ALLOWED_JOBS="${CI_DRILL_ALLOWED_JOBS:-}"
ALLOWED_SOURCE_JOBS="${CI_DRILL_ALLOWED_SOURCE_JOBS:-}"
ALLOWED_JENKINS_URLS="${CI_DRILL_ALLOWED_JENKINS_URLS:-${CI_DRILL_ALLOWED_JENKINS_URL:-}}"
ALLOWED_BACKEND_URLS="${CI_DRILL_ALLOWED_BACKEND_URLS:-${CI_DRILL_ALLOWED_BACKEND_URL:-}}"

WORK_DIR=""
JAR=""
CRUMB_FIELD=""
CRUMB_VALUE=""
STATE_FILE=""
BACKUP_FILE=""
EXPECTED_SHA_LOWER=""

usage() {
  cat <<'EOF'
Usage: scripts/jenkins/run-ci-drill.sh --phase <phase> [options]

Phases:
  prepare          Clone/back up a disposable job and set CI_SMOKE_FAIL=true
  restore          Restore the original job config (pass default) from backup
  cleanup          Delete a drill-created job or restore a pre-existing one;
                   remove local drill state/backup for the exact job
  verify-failure   Verify exact-SHA checks state failure, merge is blocked
                   (409) and failure build/log context is bounded/redacted
  verify-fix       Verify exact-SHA checks state success and a green build/log
                   context with bounded/redacted output

Required safety guards for every phase:
  --allow-disposable              Explicit disposable-drill opt-in
  --project-id <n>                Disposable project id (must be allowlisted)
  --repo <owner/repo>             Disposable repo (must be allowlisted)
  --job <name>                    Disposable Jenkins job (must be allowlisted)
  --allowed-projects <csv>        Explicit allowlist (or env CI_DRILL_ALLOWED_PROJECT_IDS)
  --allowed-repos <csv>           Explicit allowlist (or env CI_DRILL_ALLOWED_REPOS)
  --allowed-jobs <csv>            Explicit allowlist (or env CI_DRILL_ALLOWED_JOBS)
  --allowed-jenkins-url <url>     Explicit Jenkins URL allowlist
                                  (or env CI_DRILL_ALLOWED_JENKINS_URL(S))

Prepare options:
  --source-job <name>             Existing allowlisted job to clone if the target
                                  job does not exist; required in that case
  --allowed-source-jobs <csv>     Explicit source-job allowlist
                                  (or env CI_DRILL_ALLOWED_SOURCE_JOBS)

Verification options (verify-failure / verify-fix):
  --ticket-id <n>                 Disposable ticket id
  --expected-sha <40-or-64-hex>   Exact reviewed/fix SHA to assert
  --check-name <name>             Required Jenkins check name to assert
  --allowed-backend-url <url>     Explicit backend API allowlist
                                  (or env CI_DRILL_ALLOWED_BACKEND_URL(S))
  --log-limit <n>                 Log excerpt limit 1..65536 (default 4096)

Other options:
  --dry-run                       Validate guards and print the plan with no network,
                                  mutation, backup or state writes
  --env-file <file>               Private Jenkins/backend env file (mode 0600/0400)
  -h, --help                      Show this help

Environment file (mode 0600/0400) must define:
  JENKINS_URL, JENKINS_USER, JENKINS_TOKEN
  BACKEND_URL, BACKEND_TOKEN (required for verify-failure/verify-fix only)
Optional secret env values (scanned/redacted, never printed):
  JENKINS_WEBHOOK_SECRET, GITHUB_TOKEN, GH_TOKEN, AI_API_KEY
EOF
}

curl_config_quote() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "$value"
}

redact_text() {
  local text="${1:-}" secret
  for secret in "${JENKINS_TOKEN:-}" "${BACKEND_TOKEN:-}" "${JENKINS_WEBHOOK_SECRET:-}" \
      "${GITHUB_TOKEN:-}" "${GH_TOKEN:-}" "${AI_API_KEY:-}"; do
    [ -n "$secret" ] || continue
    text="${text//"$secret"/[REDACTED]}"
  done
  printf '%s' "$text" | sed -E 's#(https?://)[^/@[:space:]]+@#\1[REDACTED]@#g'
}

log_line() {
  local level="$1" message
  message="$(redact_text "$2")"
  if [ "${#message}" -gt 800 ]; then
    message="${message:0:800}...[truncated]"
  fi
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$message"
}

log_info() { log_line INFO "$1"; }
log_error() { log_line ERROR "$1" >&2; }
fail_usage() { log_error "$1"; exit 2; }
fail_drill() { log_error "$1"; exit 1; }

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
  need_command mkdir
  need_command mv
  need_command rm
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
  validate_int CI_DRILL_CONNECT_TIMEOUT_SECONDS "$CONNECT_TIMEOUT" 1 300
  validate_int CI_DRILL_MAX_TIME_SECONDS "$MAX_TIME" 1 3600
  validate_int CI_DRILL_LOG_LIMIT "$LOG_LIMIT" 1 65536
}

load_env_file() {
  [ -f "$ENV_FILE" ] || fail_usage "drill env file not found: $ENV_FILE"
  local mode
  mode=$(stat -c '%a' "$ENV_FILE" 2>/dev/null || true)
  case "$mode" in
    600|400) ;;
    *) fail_usage "drill env file must be mode 0600 or 0400 (got ${mode:-unknown})" ;;
  esac
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  [ -n "$JENKINS_URL" ] || fail_usage "JENKINS_URL is required in env file"
  [ -n "$JENKINS_USER" ] || fail_usage "JENKINS_USER is required in env file"
  [ -n "$JENKINS_TOKEN" ] || fail_usage "JENKINS_TOKEN is required in env file"
  validate_http_url JENKINS_URL "$JENKINS_URL"
  JENKINS_URL="$(normalize_url "$JENKINS_URL")"
  local combined="${JENKINS_USER}${JENKINS_TOKEN}${BACKEND_TOKEN:-}${JENKINS_WEBHOOK_SECRET:-}"
  case "$combined" in
    *$'\n'*|*$'\r'*) fail_usage "credentials in env file must not contain newlines" ;;
  esac
  if [ -n "$BACKEND_URL" ]; then
    validate_http_url BACKEND_URL "$BACKEND_URL"
    BACKEND_URL="$(normalize_url "$BACKEND_URL")"
  fi
}

validate_http_url() {
  local name="$1" value="$2"
  case "$value" in
    http://*|https://*) ;;
    *) fail_usage "$name must be an http(s) URL" ;;
  esac
  if printf '%s' "$value" | grep -Eq '[[:space:]@]'; then
    fail_usage "$name must not contain whitespace or userinfo"
  fi
}

normalize_url() {
  local url="$1"
  while [[ "$url" == */ ]]; do url="${url%/}"; done
  printf '%s' "$url"
}

validate_branch_or_slug() {
  local repo="$1"
  printf '%s' "$repo" | grep -Eq '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'
}

validate_job_name() {
  local job="$1"
  printf '%s' "$job" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
}

validate_sha() {
  printf '%s' "${1:-}" | grep -Eq '^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$'
}

csv_contains() {
  local list="${1:-}" want="$2" item
  local -a items=()
  [ -n "$list" ] || return 1
  IFS=',' read -ra items <<< "$list"
  for item in "${items[@]}"; do
    item="${item#"${item%%[![:space:]]*}"}"
    item="${item%"${item##*[![:space:]]}"}"
    [ "$item" = "$want" ] && return 0
  done
  return 1
}

csv_contains_url() {
  local list="${1:-}" want="$2" item
  local -a items=()
  [ -n "$list" ] || return 1
  IFS=',' read -ra items <<< "$list"
  for item in "${items[@]}"; do
    item="${item#"${item%%[![:space:]]*}"}"
    item="${item%"${item##*[![:space:]]}"}"
    [ -n "$item" ] || continue
    item="$(normalize_url "$item")"
    [ "$item" = "$want" ] && return 0
  done
  return 1
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --phase)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--phase requires a value"
        PHASE="$2"; shift 2 ;;
      --phase=*) PHASE="${1#*=}"; shift ;;
      --project-id)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--project-id requires a value"
        PROJECT_ID="$2"; shift 2 ;;
      --project-id=*) PROJECT_ID="${1#*=}"; shift ;;
      --ticket-id)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--ticket-id requires a value"
        TICKET_ID="$2"; shift 2 ;;
      --ticket-id=*) TICKET_ID="${1#*=}"; shift ;;
      --repo)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--repo requires a value"
        REPO="$2"; shift 2 ;;
      --repo=*) REPO="${1#*=}"; shift ;;
      --job)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--job requires a value"
        JOB="$2"; shift 2 ;;
      --job=*) JOB="${1#*=}"; shift ;;
      --source-job)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--source-job requires a value"
        SOURCE_JOB="$2"; shift 2 ;;
      --source-job=*) SOURCE_JOB="${1#*=}"; shift ;;
      --expected-sha)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--expected-sha requires a value"
        EXPECTED_SHA="$2"; shift 2 ;;
      --expected-sha=*) EXPECTED_SHA="${1#*=}"; shift ;;
      --check-name)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--check-name requires a value"
        CHECK_NAME="$2"; shift 2 ;;
      --check-name=*) CHECK_NAME="${1#*=}"; shift ;;
      --allowed-projects)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--allowed-projects requires a value"
        ALLOWED_PROJECT_IDS="$2"; shift 2 ;;
      --allowed-projects=*) ALLOWED_PROJECT_IDS="${1#*=}"; shift ;;
      --allowed-repos)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--allowed-repos requires a value"
        ALLOWED_REPOS="$2"; shift 2 ;;
      --allowed-repos=*) ALLOWED_REPOS="${1#*=}"; shift ;;
      --allowed-jobs)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--allowed-jobs requires a value"
        ALLOWED_JOBS="$2"; shift 2 ;;
      --allowed-jobs=*) ALLOWED_JOBS="${1#*=}"; shift ;;
      --allowed-source-jobs)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--allowed-source-jobs requires a value"
        ALLOWED_SOURCE_JOBS="$2"; shift 2 ;;
      --allowed-source-jobs=*) ALLOWED_SOURCE_JOBS="${1#*=}"; shift ;;
      --allowed-jenkins-url)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--allowed-jenkins-url requires a value"
        ALLOWED_JENKINS_URLS="$2"; shift 2 ;;
      --allowed-jenkins-url=*) ALLOWED_JENKINS_URLS="${1#*=}"; shift ;;
      --allowed-backend-url)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--allowed-backend-url requires a value"
        ALLOWED_BACKEND_URLS="$2"; shift 2 ;;
      --allowed-backend-url=*) ALLOWED_BACKEND_URLS="${1#*=}"; shift ;;
      --log-limit)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--log-limit requires a value"
        LOG_LIMIT="$2"; shift 2 ;;
      --log-limit=*) LOG_LIMIT="${1#*=}"; shift ;;
      --env-file)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--env-file requires a value"
        ENV_FILE="$2"; shift 2 ;;
      --env-file=*) ENV_FILE="${1#*=}"; shift ;;
      --allow-disposable) ALLOW_DISPOSABLE=1; shift ;;
      --dry-run) DRY_RUN=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) fail_usage "unknown argument: $1" ;;
    esac
  done
}

validate_guards() {
  [ "$ALLOW_DISPOSABLE" -eq 1 ] || fail_usage "--allow-disposable is required for every drill phase"
  case "$PHASE" in
    prepare|restore|cleanup|verify-failure|verify-fix) ;;
    '') fail_usage "--phase is required" ;;
    *) fail_usage "--phase must be one of prepare, restore, cleanup, verify-failure, verify-fix" ;;
  esac
  [ -n "$PROJECT_ID" ] || fail_usage "--project-id is required"
  case "$PROJECT_ID" in
    ''|*[!0-9]*) fail_usage "--project-id must be a positive integer" ;;
  esac
  [ "$PROJECT_ID" -ge 1 ] || fail_usage "--project-id must be a positive integer"
  [ -n "$REPO" ] || fail_usage "--repo is required"
  validate_branch_or_slug "$REPO" || fail_usage "--repo must be owner/repo"
  [ -n "$JOB" ] || fail_usage "--job is required"
  validate_job_name "$JOB" || fail_usage "--job contains unsafe characters"

  [ -n "$ALLOWED_PROJECT_IDS" ] || fail_usage "explicit --allowed-projects/CI_DRILL_ALLOWED_PROJECT_IDS is required"
  csv_contains "$ALLOWED_PROJECT_IDS" "$PROJECT_ID" \
    || fail_usage "project $PROJECT_ID is not in the explicit disposable allowlist"
  [ -n "$ALLOWED_REPOS" ] || fail_usage "explicit --allowed-repos/CI_DRILL_ALLOWED_REPOS is required"
  csv_contains "$ALLOWED_REPOS" "$REPO" \
    || fail_usage "repo $REPO is not in the explicit disposable allowlist"
  [ -n "$ALLOWED_JOBS" ] || fail_usage "explicit --allowed-jobs/CI_DRILL_ALLOWED_JOBS is required"
  csv_contains "$ALLOWED_JOBS" "$JOB" \
    || fail_usage "job $JOB is not in the explicit disposable allowlist"
  [ -n "$ALLOWED_JENKINS_URLS" ] || fail_usage "explicit --allowed-jenkins-url/CI_DRILL_ALLOWED_JENKINS_URLS is required"
  csv_contains_url "$ALLOWED_JENKINS_URLS" "$JENKINS_URL" \
    || fail_usage "Jenkins URL is not in the explicit disposable allowlist"

  if [ -n "$SOURCE_JOB" ]; then
    validate_job_name "$SOURCE_JOB" || fail_usage "--source-job contains unsafe characters"
    [ -n "$ALLOWED_SOURCE_JOBS" ] \
      || fail_usage "explicit --allowed-source-jobs/CI_DRILL_ALLOWED_SOURCE_JOBS is required with --source-job"
    csv_contains "$ALLOWED_SOURCE_JOBS" "$SOURCE_JOB" \
      || fail_usage "source job $SOURCE_JOB is not in the explicit source-job allowlist"
  fi

  case "$PHASE" in
    verify-failure|verify-fix)
      [ -n "$TICKET_ID" ] || fail_usage "--ticket-id is required for $PHASE"
      case "$TICKET_ID" in
        ''|*[!0-9]*) fail_usage "--ticket-id must be a positive integer" ;;
      esac
      [ "$TICKET_ID" -ge 1 ] || fail_usage "--ticket-id must be a positive integer"
      validate_sha "$EXPECTED_SHA" || fail_usage "--expected-sha must be a 40 or 64 character hex SHA"
      EXPECTED_SHA_LOWER="$(printf '%s' "$EXPECTED_SHA" | tr 'A-F' 'a-f')"
      case "$CHECK_NAME" in
        '') ;;
        *[!A-Za-z0-9._/-]*|--) fail_usage "--check-name contains unsafe characters" ;;
      esac
      if [ -n "$CHECK_NAME" ] && [ "${#CHECK_NAME}" -gt 128 ]; then
        fail_usage "--check-name is too long"
      fi
      [ -n "$BACKEND_URL" ] || fail_usage "BACKEND_URL is required in env file for $PHASE"
      [ -n "$BACKEND_TOKEN" ] || fail_usage "BACKEND_TOKEN is required in env file for $PHASE"
      [ -n "$ALLOWED_BACKEND_URLS" ] || fail_usage "explicit --allowed-backend-url/CI_DRILL_ALLOWED_BACKEND_URLS is required"
      csv_contains_url "$ALLOWED_BACKEND_URLS" "$BACKEND_URL" \
        || fail_usage "backend URL is not in the explicit disposable allowlist"
      ;;
  esac
}

print_dry_run() {
  case "$PHASE" in
    prepare)
      log_info "dry-run: would prepare disposable job=$JOB repo=$REPO project=$PROJECT_ID source=${SOURCE_JOB:-<required if target missing>}; backup existing/cloned config and set CI_SMOKE_FAIL=true (no mutation)"
      ;;
    restore)
      log_info "dry-run: would restore disposable job=$JOB project=$PROJECT_ID repo=$REPO from its saved original backup (no mutation)"
      ;;
    cleanup)
      log_info "dry-run: would remove drill state/backup for job=$JOB; delete only a drill-created target job or restore a pre-existing one (no mutation)"
      ;;
    verify-failure)
      log_info "dry-run: would verify failed exact-SHA checks, blocked merge and bounded/redacted failure logs for ticket=$TICKET_ID job=$JOB sha=$EXPECTED_SHA_LOWER (no network)"
      ;;
    verify-fix)
      log_info "dry-run: would verify green exact-SHA checks and bounded/redacted fix logs for ticket=$TICKET_ID job=$JOB sha=$EXPECTED_SHA_LOWER (no network)"
      ;;
  esac
  exit 0
}

setup_workdir() {
  WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ci-drill.XXXXXX")"
  trap 'rm -rf "$WORK_DIR"' EXIT
  JAR="$WORK_DIR/cookies.jar"
  : > "$JAR"
  chmod 600 "$JAR"
}

curl_jenkins() {
  local auth
  auth="$(curl_config_quote "$JENKINS_USER:$JENKINS_TOKEN")"
  "$CURL_BIN" --config <(printf 'user = "%s"\n' "$auth") "$@"
}

curl_backend() {
  local auth
  auth="$(curl_config_quote "Authorization: Bearer $BACKEND_TOKEN")"
  "$CURL_BIN" --config <(printf 'header = "%s"\n' "$auth") "$@"
}

jenkins_get() {
  local url="$1" body="$2" err="$3" code
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -b "$JAR" -c "$JAR" -o "$body" -w '%{http_code}' "$url" 2>"$err") || true
  printf '%s' "${code:-000}"
}

backend_get() {
  local url="$1" body="$2" err="$3" code
  code=$(curl_backend -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -o "$body" -w '%{http_code}' "$url" 2>"$err") || true
  printf '%s' "${code:-000}"
}

backend_post_json() {
  local url="$1" data_file="$2" body="$3" err="$4" code
  code=$(curl_backend -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -X POST -H 'Content-Type: application/json' \
    --data-binary "@$data_file" -o "$body" -w '%{http_code}' "$url" 2>"$err") || true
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
    fail_drill "Jenkins crumb request failed (HTTP $code)"
  fi
  CRUMB_FIELD=$("$JQ_BIN" -r '.crumbRequestField // empty' "$body" 2>/dev/null || true)
  CRUMB_VALUE=$("$JQ_BIN" -r '.crumb // empty' "$body" 2>/dev/null || true)
  if [ -z "$CRUMB_FIELD" ] || [ -z "$CRUMB_VALUE" ]; then
    fail_drill "Jenkins crumb response was missing field/value"
  fi
  case "$CRUMB_FIELD" in
    *[!A-Za-z0-9_-]*|'') fail_drill "Jenkins crumb field is invalid" ;;
  esac
}

jenkins_job_exists() {
  local job="$1" body="$WORK_DIR/exists.json" err="$WORK_DIR/exists.err" code
  code=$(jenkins_get "$JENKINS_URL/job/$job/api/json" "$body" "$err")
  case "$code" in
    200) return 0 ;;
    404) return 1 ;;
    *) fail_drill "Jenkins job lookup for $job failed (HTTP $code)" ;;
  esac
}

fetch_job_config() {
  local job="$1" out="$2" err="$WORK_DIR/config-get.err" code
  code=$(jenkins_get "$JENKINS_URL/job/$job/config.xml" "$out" "$err")
  if [ "$code" != "200" ]; then
    fail_drill "could not read Jenkins config for $job (HTTP $code)"
  fi
}

post_jenkins_xml() {
  local path="$1" xml_file="$2" label="$3" body="$WORK_DIR/post.body" err="$WORK_DIR/post.err" code
  if [ -z "$CRUMB_FIELD" ] || [ -z "$CRUMB_VALUE" ]; then fetch_crumb; fi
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
    *) fail_drill "$label failed (HTTP $code)" ;;
  esac
}

post_jenkins_action() {
  local path="$1" label="$2" body="$WORK_DIR/action.body" err="$WORK_DIR/action.err" code
  if [ -z "$CRUMB_FIELD" ] || [ -z "$CRUMB_VALUE" ]; then fetch_crumb; fi
  code=$(curl_jenkins -sS \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -o "$body" -w '%{http_code}' -X POST \
    -b "$JAR" -c "$JAR" \
    -H "$CRUMB_FIELD: $CRUMB_VALUE" \
    "$JENKINS_URL$path" 2>"$err") || true
  code="${code:-000}"
  case "$code" in
    200|201|202|204|302) return 0 ;;
    *) fail_drill "$label failed (HTTP $code)" ;;
  esac
}

file_contains_secret() {
  local file="$1" content secret
  [ -f "$file" ] || return 1
  content="$(cat "$file" 2>/dev/null || true)"
  for secret in "${JENKINS_TOKEN:-}" "${BACKEND_TOKEN:-}" "${JENKINS_WEBHOOK_SECRET:-}" \
      "${GITHUB_TOKEN:-}" "${GH_TOKEN:-}" "${AI_API_KEY:-}"; do
    [ -n "$secret" ] || continue
    if [[ "$content" == *"$secret"* ]]; then return 0; fi
  done
  return 1
}

check_repo_in_xml() {
  local file="$1" repo="$2"
  grep -Fq "$repo" "$file" || fail_drill "job config does not reference disposable repo $repo"
}

patch_ci_smoke_default() {
  local input="$1" output="$2" desired="$3"
  case "$desired" in true|false) ;; *) fail_usage "invalid CI_SMOKE_FAIL default: $desired" ;; esac
  awk -v desired="$desired" '
    BEGIN { in_bool=0; saw_name=0; found_name=0; patched=0 }
    /<hudson\.model\.BooleanParameterDefinition>/ { in_bool=1; saw_name=0 }
    in_bool && /<name>CI_SMOKE_FAIL<\/name>/ { saw_name=1; found_name=1 }
    in_bool && saw_name && /<defaultValue>(true|false)<\/defaultValue>/ {
      sub(/<defaultValue>(true|false)<\/defaultValue>/, "<defaultValue>" desired "</defaultValue>")
      patched=1
      saw_name=0
    }
    in_bool && /<\/hudson\.model\.BooleanParameterDefinition>/ { in_bool=0; saw_name=0 }
    { print }
    END { if (!found_name || !patched) exit 3 }
  ' "$input" > "$output" || fail_drill "job config is missing CI_SMOKE_FAIL boolean parameter; onboard with the fg-147 template first"
}

ci_smoke_default_value() {
  local file="$1"
  awk '
    /<hudson\.model\.BooleanParameterDefinition>/ { in_bool=1; saw_name=0 }
    in_bool && /<name>CI_SMOKE_FAIL<\/name>/ { saw_name=1 }
    in_bool && saw_name && /<defaultValue>(true|false)<\/defaultValue>/ {
      line=$0
      sub(/.*<defaultValue>/, "", line)
      sub(/<\/defaultValue>.*/, "", line)
      print line
      exit
    }
    in_bool && /<\/hudson\.model\.BooleanParameterDefinition>/ { in_bool=0; saw_name=0 }
  ' "$file"
}

make_backup() {
  local source_file="$1" prefix="$2"
  mkdir -p "$BACKUP_DIR" || fail_drill "could not create drill backup directory"
  chmod 700 "$BACKUP_DIR" 2>/dev/null || true
  if file_contains_secret "$source_file"; then
    fail_drill "job config contains a secret value; refusing to back it up"
  fi
  BACKUP_FILE="$BACKUP_DIR/${JOB}.${prefix}.$(date -u +%Y%m%dT%H%M%SZ).$$.xml"
  cp "$source_file" "$BACKUP_FILE" || fail_drill "could not write drill backup"
  chmod 600 "$BACKUP_FILE"
}

write_state() {
  local created="$1" backup_file="$2" created_json
  if [ "$created" -eq 1 ]; then created_json=true; else created_json=false; fi
  mkdir -p "$STATE_DIR" || fail_drill "could not create drill state directory"
  chmod 700 "$STATE_DIR" 2>/dev/null || true
  local tmp="$STATE_DIR/.${JOB}.state.$$.tmp"
  "$JQ_BIN" -n \
    --arg job "$JOB" \
    --arg jenkinsUrl "$JENKINS_URL" \
    --arg projectId "$PROJECT_ID" \
    --arg repo "$REPO" \
    --argjson created "$created_json" \
    --arg backupFile "$backup_file" \
    --arg preparedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{
      disposableDrill: true,
      job: $job,
      jenkinsUrl: $jenkinsUrl,
      projectId: $projectId,
      repo: $repo,
      created: $created,
      backupFile: $backupFile,
      preparedAt: $preparedAt
    }' > "$tmp" || fail_drill "could not render drill state"
  chmod 600 "$tmp"
  mv -f "$tmp" "$STATE_FILE"
}

load_state() {
  STATE_FILE="$STATE_DIR/$JOB.json"
  [ -f "$STATE_FILE" ] || fail_drill "drill state not found for job $JOB; prepare first"
  local mode
  mode=$(stat -c '%a' "$STATE_FILE" 2>/dev/null || true)
  case "$mode" in
    600|400) ;;
    *) fail_drill "drill state file must be mode 0600 or 0400" ;;
  esac
  local state_job state_url state_project state_repo
  state_job=$("$JQ_BIN" -r '.job // empty' "$STATE_FILE" 2>/dev/null || true)
  state_url=$("$JQ_BIN" -r '.jenkinsUrl // empty' "$STATE_FILE" 2>/dev/null || true)
  state_project=$("$JQ_BIN" -r '.projectId // empty' "$STATE_FILE" 2>/dev/null || true)
  state_repo=$("$JQ_BIN" -r '.repo // empty' "$STATE_FILE" 2>/dev/null || true)
  [ "$state_job" = "$JOB" ] || fail_drill "drill state does not match job $JOB"
  [ "$state_url" = "$JENKINS_URL" ] || fail_drill "drill state does not match Jenkins URL"
  [ "$state_project" = "$PROJECT_ID" ] || fail_drill "drill state does not match project $PROJECT_ID"
  [ "$state_repo" = "$REPO" ] || fail_drill "drill state does not match repo $REPO"
  created=$("$JQ_BIN" -r '.created // false' "$STATE_FILE" 2>/dev/null || true)
  case "$created" in true|false) ;; *) fail_drill "drill state has invalid created flag" ;; esac
  backup_file=$("$JQ_BIN" -r '.backupFile // empty' "$STATE_FILE" 2>/dev/null || true)
  [ -n "$backup_file" ] || fail_drill "drill state has no backup file"
  [ -f "$backup_file" ] || fail_drill "drill backup file is missing"
  BACKUP_FILE="$backup_file"
  STATE_CREATED="$created"
}

phase_prepare() {
  STATE_FILE="$STATE_DIR/$JOB.json"
  if [ -e "$STATE_FILE" ]; then
    fail_drill "previous drill state exists for job $JOB; run restore/cleanup or remove it explicitly"
  fi
  local original="$WORK_DIR/original.xml" desired="$WORK_DIR/desired.xml" verify="$WORK_DIR/verify.xml"
  local created=0
  if jenkins_job_exists "$JOB"; then
    fetch_job_config "$JOB" "$original"
    check_repo_in_xml "$original" "$REPO"
    make_backup "$original" original
    created=0
  else
    [ -n "$SOURCE_JOB" ] || fail_drill "--source-job is required when disposable target job $JOB does not exist"
    [ "$SOURCE_JOB" != "$JOB" ] || fail_drill "--source-job must differ from the disposable target job"
    fetch_job_config "$SOURCE_JOB" "$original"
    check_repo_in_xml "$original" "$REPO"
    make_backup "$original" source-original
    created=1
  fi
  patch_ci_smoke_default "$original" "$desired" true
  fetch_crumb
  if [ "$created" -eq 1 ]; then
    log_info "creating disposable drill job $JOB cloned from allowlisted source job"
    post_jenkins_xml "/createItem?name=$JOB" "$desired" "disposable job create"
  else
    log_info "updating disposable drill job $JOB to CI_SMOKE_FAIL=true"
    post_jenkins_xml "/job/$JOB/config.xml" "$desired" "disposable job update"
  fi
  fetch_job_config "$JOB" "$verify"
  fetched_default=$(ci_smoke_default_value "$verify")
  if [ "$fetched_default" != "true" ]; then
    fail_drill "disposable job $JOB did not retain CI_SMOKE_FAIL=true after update"
  fi
  write_state "$created" "$BACKUP_FILE"
  local created_label=false
  if [ "$created" -eq 1 ]; then created_label=true; fi
  log_info "prepared drill job=$JOB project=$PROJECT_ID repo=$REPO created=$created_label backup=$(basename "$BACKUP_FILE")"
}

phase_restore() {
  load_state
  if file_contains_secret "$BACKUP_FILE"; then
    fail_drill "refusing to restore a backup that contains a secret value"
  fi
  fetch_crumb
  if jenkins_job_exists "$JOB"; then
    post_jenkins_xml "/job/$JOB/config.xml" "$BACKUP_FILE" "disposable job restore"
  else
    post_jenkins_xml "/createItem?name=$JOB" "$BACKUP_FILE" "disposable job recreate from backup"
  fi
  log_info "restored drill job=$JOB project=$PROJECT_ID repo=$REPO backup=$(basename "$BACKUP_FILE")"
}

phase_cleanup() {
  load_state
  if [ "$STATE_CREATED" = "true" ]; then
    if jenkins_job_exists "$JOB"; then
      fetch_crumb
      post_jenkins_action "/job/$JOB/doDelete" "disposable job delete"
      log_info "deleted drill-created job=$JOB project=$PROJECT_ID repo=$REPO"
    else
      log_info "drill-created job=$JOB already absent"
    fi
  else
    if ! jenkins_job_exists "$JOB"; then
      fail_drill "pre-existing disposable job $JOB is missing; backup retained at $(basename "$BACKUP_FILE")"
    fi
    fetch_crumb
    if file_contains_secret "$BACKUP_FILE"; then
      fail_drill "refusing to restore a backup that contains a secret value"
    fi
    post_jenkins_xml "/job/$JOB/config.xml" "$BACKUP_FILE" "disposable job restore before cleanup"
    log_info "restored pre-existing job=$JOB project=$PROJECT_ID repo=$REPO before cleanup"
  fi
  rm -f "$STATE_FILE" "$BACKUP_FILE"
  log_info "removed drill state/backup for job=$JOB project=$PROJECT_ID repo=$REPO"
}

phase_verify() {
  local expected_phase="$1" expected_status="$2"
  local checks_body="$WORK_DIR/checks.json" checks_err="$WORK_DIR/checks.err"
  local code head state gate_state gate_reason checks_count check_state
  code=$(backend_get "$BACKEND_URL/v1/git/$TICKET_ID/review/checks" "$checks_body" "$checks_err")
  if [ "$code" != "200" ]; then
    fail_drill "$expected_phase: review checks request failed (HTTP $code)"
  fi
  if ! "$JQ_BIN" -e '.success == true' "$checks_body" >/dev/null 2>&1; then
    fail_drill "$expected_phase: review checks response was not successful"
  fi
  head=$("$JQ_BIN" -r '.data.headSha // ""' "$checks_body" 2>/dev/null || true)
  state=$("$JQ_BIN" -r '.data.state // ""' "$checks_body" 2>/dev/null || true)
  gate_state=$("$JQ_BIN" -r '.data.gate.state // ""' "$checks_body" 2>/dev/null || true)
  gate_reason=$("$JQ_BIN" -r '.data.gate.reason // ""' "$checks_body" 2>/dev/null || true)
  checks_count=$("$JQ_BIN" -r '(.data.checks // []) | length' "$checks_body" 2>/dev/null || true)
  check_state=""
  if [ -n "$CHECK_NAME" ]; then
    check_state=$("$JQ_BIN" -r --arg name "$CHECK_NAME" '
      ((.data.checks // []) | map(select(.name == $name)) | .[0].state) // "missing"
    ' "$checks_body" 2>/dev/null || true)
  fi
  head="$(printf '%s' "$head" | tr 'A-F' 'a-f')"
  if [ -z "$head" ] || [ "$head" != "$EXPECTED_SHA_LOWER" ]; then
    fail_drill "$expected_phase: review checks head does not match expected exact SHA"
  fi
  if [ "$expected_phase" = "verify-failure" ]; then
    if [ "$state" != "failure" ] && [ "$gate_state" != "failure" ]; then
      fail_drill "verify-failure: review checks are not in failure state (state=${state:-unknown} gate=${gate_state:-unknown})"
    fi
    if [ -n "$CHECK_NAME" ] && [ "$check_state" != "failure" ]; then
      fail_drill "verify-failure: required check $CHECK_NAME is not failed (state=${check_state:-unknown})"
    fi
    local merge_body="$WORK_DIR/merge.json" merge_data="$WORK_DIR/merge-request.json"
    local merge_err="$WORK_DIR/merge.err" merge_code merge_success merge_state merge_reason merge_error_code
    printf '{"expectedHeadSha":"%s"}\n' "$EXPECTED_SHA_LOWER" > "$merge_data"
    merge_code=$(backend_post_json "$BACKEND_URL/v1/git/$TICKET_ID/review/merge" \
      "$merge_data" "$merge_body" "$merge_err")
    if [ "$merge_code" != "409" ]; then
      fail_drill "verify-failure: merge was not blocked with 409 (HTTP $merge_code)"
    fi
    merge_success=$("$JQ_BIN" -r '(.success // false) | tostring' "$merge_body" 2>/dev/null || true)
    merge_state=$("$JQ_BIN" -r '.error.details.state // .data.state // ""' "$merge_body" 2>/dev/null || true)
    merge_reason=$("$JQ_BIN" -r '.error.details.reason // .data.reason // ""' "$merge_body" 2>/dev/null || true)
    merge_error_code=$("$JQ_BIN" -r '.error.code // ""' "$merge_body" 2>/dev/null || true)
    [ "$merge_success" = "false" ] || fail_drill "verify-failure: merge response did not report failure"
    case "$merge_state:$merge_reason:$merge_error_code" in
      failure:*|*:check_failed:*|*:required_check_failed:*|*:required_check_missing:*|*:checks_not_green:*|*:ci_not_green:*|*:*:CI_CHECKS_NOT_GREEN)
        ;;
      *)
        fail_drill "verify-failure: merge rejection did not carry failed-check evidence"
        ;;
    esac
  else
    if [ "$gate_state" != "success" ] && ! { [ -z "$gate_state" ] && [ "$state" = "success" ]; }; then
      fail_drill "verify-fix: review checks are not green (state=${state:-unknown} gate=${gate_state:-unknown})"
    fi
    if [ -n "$CHECK_NAME" ] && [ "$check_state" != "success" ]; then
      fail_drill "verify-fix: required check $CHECK_NAME is not green (state=${check_state:-unknown})"
    fi
  fi

  # Exact-SHA build evidence.
  local builds_body="$WORK_DIR/builds.json" builds_err="$WORK_DIR/builds.err"
  local builds_code build_id build_status build_job build_number build_head build_filter
  builds_code=$(backend_get "$BACKEND_URL/v1/tickets/$TICKET_ID/ci/builds?limit=50" "$builds_body" "$builds_err")
  if [ "$builds_code" != "200" ]; then
    fail_drill "$expected_phase: CI builds request failed (HTTP $builds_code)"
  fi
  build_filter='(.data.builds // []) | map(select(((.headSha // "") | ascii_downcase) == $sha and (.status // "") == $status))'
  build_id=$("$JQ_BIN" -r --arg sha "$EXPECTED_SHA_LOWER" --arg status "$expected_status" \
    "$build_filter | .[0].id // empty" "$builds_body" 2>/dev/null || true)
  if [ -z "$build_id" ]; then
    fail_drill "$expected_phase: no $expected_status CI build found for exact SHA"
  fi
  build_status=$("$JQ_BIN" -r --arg sha "$EXPECTED_SHA_LOWER" --arg status "$expected_status" \
    "$build_filter | .[0].status // empty" "$builds_body" 2>/dev/null || true)
  build_job=$("$JQ_BIN" -r --arg sha "$EXPECTED_SHA_LOWER" --arg status "$expected_status" \
    "$build_filter | .[0].jobPath // empty" "$builds_body" 2>/dev/null || true)
  build_number=$("$JQ_BIN" -r --arg sha "$EXPECTED_SHA_LOWER" --arg status "$expected_status" \
    "$build_filter | .[0].buildNumber // empty | tostring" "$builds_body" 2>/dev/null || true)
  build_head=$("$JQ_BIN" -r --arg sha "$EXPECTED_SHA_LOWER" --arg status "$expected_status" \
    "$build_filter | .[0].headSha // empty" "$builds_body" 2>/dev/null || true)
  build_head="$(printf '%s' "$build_head" | tr 'A-F' 'a-f')"
  if [ -z "$build_id" ] || [ "$build_status" != "$expected_status" ] || [ "$build_head" != "$EXPECTED_SHA_LOWER" ]; then
    fail_drill "$expected_phase: CI build evidence did not match exact SHA/status"
  fi

  # Bounded/redacted failure/fix log context evidence.
  local logs_body="$WORK_DIR/logs.json" logs_err="$WORK_DIR/logs.err"
  local log_code log_chars truncated log_text secret
  log_code=$(backend_get \
    "$BACKEND_URL/v1/tickets/$TICKET_ID/ci/builds/$build_id/logs?limit=$LOG_LIMIT" \
    "$logs_body" "$logs_err")
  if [ "$log_code" != "200" ]; then
    fail_drill "$expected_phase: CI log request failed (HTTP $log_code)"
  fi
  log_chars=$("$JQ_BIN" -r '(.data.text // "") | length' "$logs_body" 2>/dev/null || true)
  truncated=$("$JQ_BIN" -r '(.data.truncated // false) | tostring' "$logs_body" 2>/dev/null || true)
  case "$log_chars" in
    ''|*[!0-9]*) fail_drill "$expected_phase: could not parse CI log response" ;;
  esac
  if [ "$log_chars" -gt "$LOG_LIMIT" ]; then
    fail_drill "$expected_phase: CI log excerpt exceeded requested bound"
  fi
  if [ "$log_chars" -eq 0 ]; then
    fail_drill "$expected_phase: CI log excerpt was empty"
  fi
  log_text=$("$JQ_BIN" -r '.data.text // ""' "$logs_body" 2>/dev/null || true)
  for secret in "${JENKINS_TOKEN:-}" "${BACKEND_TOKEN:-}" "${JENKINS_WEBHOOK_SECRET:-}" \
      "${GITHUB_TOKEN:-}" "${GH_TOKEN:-}" "${AI_API_KEY:-}"; do
    [ -n "$secret" ] || continue
    if [[ "$log_text" == *"$secret"* ]]; then
      fail_drill "$expected_phase: CI log excerpt contained a secret value (redacted)"
    fi
  done
  if printf '%s' "$log_text" | grep -Eq '(^|[^A-Za-z0-9_])(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|oc_sk_[A-Za-z0-9_-]{16,})'; then
    fail_drill "$expected_phase: CI log excerpt contained a credential-shaped token (redacted)"
  fi
  if printf '%s' "$log_text" | grep -Fq -- '-----BEGIN '; then
    fail_drill "$expected_phase: CI log excerpt contained private-key material (redacted)"
  fi

  local safe_reason="${gate_reason:-${merge_reason:-}}"
  if [ -z "$safe_reason" ] && [ "$expected_phase" = "verify-fix" ]; then safe_reason="green"; fi
  case "$safe_reason" in
    *[!A-Za-z0-9_.-]*|'') safe_reason="not_green" ;;
  esac
  if [ "${#safe_reason}" -gt 64 ]; then safe_reason="${safe_reason:0:64}"; fi
  log_info "verified ${expected_phase#verify-}: ticket=$TICKET_ID project=$PROJECT_ID head=$EXPECTED_SHA_LOWER state=$state gate=$gate_state reason=$safe_reason checks=$checks_count merge=$([ "$expected_phase" = "verify-failure" ] && printf '%s' "${merge_code:-n/a}" || printf 'n/a') build=$build_id status=$build_status job=$build_job build_number=$build_number log_chars=$log_chars truncated=$truncated"
}

main() {
  parse_args "$@"
  require_deps
  validate_settings
  load_env_file
  validate_guards
  if [ "$DRY_RUN" -eq 1 ]; then
    print_dry_run
  fi
  setup_workdir
  case "$PHASE" in
    prepare) phase_prepare ;;
    restore) phase_restore ;;
    cleanup) phase_cleanup ;;
    verify-failure) phase_verify verify-failure failure ;;
    verify-fix) phase_verify verify-fix success ;;
  esac
}

main "$@"
