#!/usr/bin/env bash
# Disposable local Jenkins pilot fixture/state writer (fg-148 FR4/NFR2).
#
# Writes mode-0600 fixtures.json and state.json for local smoke runs. It
# refuses local PAT mode unless --allow-local-pat or ALLOW_LOCAL_PAT=1 is set,
# and never writes or prints raw token/secret values.
set -euo pipefail
umask 077

OUTPUT_DIR="${PILOT_FIXTURE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-jenkins-pilot}"
PROJECT_ID="${PILOT_PROJECT_ID:-1}"
REPO="${PILOT_REPO:-proundmega/planner-test}"
BASE_BRANCH="${PILOT_BASE_BRANCH:-master}"
JOB="${PILOT_JOB:-planner-test}"
TICKET_ID="${PILOT_TICKET_ID:-pilot-smoke}"
GIT_SHA="${PILOT_GIT_SHA:-0000000000000000000000000000000000000000}"
GITHUB_AUTH_MODE_VALUE="${GITHUB_AUTH_MODE:-app}"
ALLOW_LOCAL_PAT_FLAG=0
REDACTED="[REDACTED]"

usage() {
  cat <<'EOF'
Usage: scripts/jenkins/write-pilot-fixtures.sh [options]

Writes disposable local pilot JSON files:
  <output-dir>/fixtures.json  (mode 0600)
  <output-dir>/state.json     (mode 0600)

Options:
  --output-dir <dir>       Target directory (default:
                           ${XDG_STATE_HOME:-$HOME/.local/state}/vibecode-jenkins-pilot)
  --project-id <n>         Pilot project id (default: 1)
  --repo <owner/repo>      Pilot repo (default: proundmega/planner-test)
  --base-branch <branch>   Pilot base branch (default: master)
  --job <name>             Pilot Jenkins job (default: planner-test)
  --ticket-id <id>         Disposable pilot ticket id (default: pilot-smoke)
  --git-sha <sha>          Exact 40/64-hex SHA (default: all zeros)
  --github-auth-mode <mode> app (default) or pat (local-only explicit opt-in)
  --allow-local-pat        Explicitly allow local PAT mode for this run
  -h, --help               Show this help

Environment:
  ALLOW_LOCAL_PAT=1        Alternative explicit opt-in for local PAT mode.
  GITHUB_AUTH_MODE=pat     Refused without the opt-in above.
  JENKINS_TOKEN/GITHUB_TOKEN/GH_TOKEN are never written or printed; fixture
  token fields are recorded only as [REDACTED].

PAT/shared-token mode is for disposable local smoke runs only. Production and
shared deployments must use GitHub App mode (ALLOW_PAT=false).
EOF
}

redact_text() {
  local text="${1:-}" secret
  for secret in "${JENKINS_TOKEN:-}" "${GITHUB_TOKEN:-}" "${GH_TOKEN:-}" "${AI_API_KEY:-}"; do
    [ -n "$secret" ] || continue
    text="${text//"$secret"/$REDACTED}"
  done
  printf '%s' "$text" | sed -E 's#(https?://)[^/@[:space:]]+@#\1[REDACTED]@#g'
}

log_line() {
  local level="$1" message
  message="$(redact_text "$2")"
  if [ "${#message}" -gt 500 ]; then
    message="${message:0:500}...[truncated]"
  fi
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$message"
}

fail_usage() {
  log_line ERROR "$1"
  exit 2
}

validate_branch() {
  local ref="${1:-}"
  [ -n "$ref" ] && [ "${#ref}" -le 255 ] || return 1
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

while [ "$#" -gt 0 ]; do
  case "$1" in
    --output-dir)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--output-dir requires a value"
      OUTPUT_DIR="$2"
      shift 2
      ;;
    --project-id)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--project-id requires a value"
      PROJECT_ID="$2"
      shift 2
      ;;
    --repo)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--repo requires a value"
      REPO="$2"
      shift 2
      ;;
    --base-branch)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--base-branch requires a value"
      BASE_BRANCH="$2"
      shift 2
      ;;
    --job)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--job requires a value"
      JOB="$2"
      shift 2
      ;;
    --ticket-id)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--ticket-id requires a value"
      TICKET_ID="$2"
      shift 2
      ;;
    --git-sha)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--git-sha requires a value"
      GIT_SHA="$2"
      shift 2
      ;;
    --github-auth-mode)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail_usage "--github-auth-mode requires a value"
      GITHUB_AUTH_MODE_VALUE="$2"
      shift 2
      ;;
    --allow-local-pat)
      ALLOW_LOCAL_PAT_FLAG=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail_usage "unknown argument: $1"
      ;;
  esac
done

for cmd in jq date mktemp chmod mkdir mv; do
  command -v "$cmd" >/dev/null 2>&1 || fail_usage "missing required command: $cmd"
done

GITHUB_AUTH_MODE_VALUE="$(printf '%s' "$GITHUB_AUTH_MODE_VALUE" | tr '[:upper:]' '[:lower:]')"
case "$GITHUB_AUTH_MODE_VALUE" in
  app|pat) ;;
  *) fail_usage "--github-auth-mode/GITHUB_AUTH_MODE must be app or pat" ;;
esac

if [ "$GITHUB_AUTH_MODE_VALUE" = "pat" ] && [ "$ALLOW_LOCAL_PAT_FLAG" -ne 1 ] \
    && [ "${ALLOW_LOCAL_PAT:-}" != "1" ] && [ "${ALLOW_LOCAL_PAT:-}" != "true" ]; then
  fail_usage "local PAT mode is disabled: pass --allow-local-pat or set ALLOW_LOCAL_PAT=1 for disposable local smoke only"
fi

case "$PROJECT_ID" in
  ''|*[!0-9]*) fail_usage "--project-id must be a positive integer" ;;
esac
[ "$PROJECT_ID" -ge 1 ] || fail_usage "--project-id must be a positive integer"
printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' \
  || fail_usage "--repo must be owner/repo"
validate_branch "$BASE_BRANCH" || fail_usage "--base-branch is not a valid git branch"
printf '%s' "$JOB" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' \
  || fail_usage "--job contains unsafe characters"
printf '%s' "$TICKET_ID" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' \
  || fail_usage "--ticket-id contains unsafe characters"
printf '%s' "$GIT_SHA" | grep -Eq '^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$' \
  || fail_usage "--git-sha must be a 40 or 64 character hex SHA"
if printf '%s' "$OUTPUT_DIR" | grep -Eq '[[:cntrl:]]'; then
  fail_usage "--output-dir contains control characters"
fi

mkdir -p "$OUTPUT_DIR" || fail_usage "could not create output directory"
chmod 700 "$OUTPUT_DIR" 2>/dev/null || true
TMP_DIR="$(mktemp -d "$OUTPUT_DIR/.pilot.XXXXXX")" || fail_usage "could not create temp directory"
trap 'rm -rf "$TMP_DIR"' EXIT

NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
GITHUB_TOKEN_STATE="null"
if [ -n "${GITHUB_TOKEN:-}" ] || [ -n "${GH_TOKEN:-}" ]; then
  GITHUB_TOKEN_STATE="\"$REDACTED\""
fi
JENKINS_TOKEN_STATE="null"
if [ -n "${JENKINS_TOKEN:-}" ]; then
  JENKINS_TOKEN_STATE="\"$REDACTED\""
fi

jq -n \
  --argjson projectId "$PROJECT_ID" \
  --arg repo "$REPO" \
  --arg baseBranch "$BASE_BRANCH" \
  --arg job "$JOB" \
  --arg ticketId "$TICKET_ID" \
  --arg gitSha "$GIT_SHA" \
  --arg githubAuthMode "$GITHUB_AUTH_MODE_VALUE" \
  --arg githubTokenState "$GITHUB_TOKEN_STATE" \
  --arg jenkinsTokenState "$JENKINS_TOKEN_STATE" \
  --arg createdAt "$NOW" \
  '{
    disposableLocalPilot: true,
    projectId: $projectId,
    repo: $repo,
    baseBranch: $baseBranch,
    job: $job,
    ticketId: $ticketId,
    gitSha: $gitSha,
    githubAuthMode: $githubAuthMode,
    credentials: {
      githubToken: (if $githubTokenState == "null" then null else "[REDACTED]" end),
      jenkinsToken: (if $jenkinsTokenState == "null" then null else "[REDACTED]" end)
    },
    createdAt: $createdAt,
    note: "Disposable local smoke fixture only; files are mode 0600 and contain no secrets."
  }' > "$TMP_DIR/fixtures.json" || fail_usage "could not render fixtures JSON"

jq -n \
  --argjson projectId "$PROJECT_ID" \
  --arg repo "$REPO" \
  --arg baseBranch "$BASE_BRANCH" \
  --arg job "$JOB" \
  --arg gitSha "$GIT_SHA" \
  --arg githubAuthMode "$GITHUB_AUTH_MODE_VALUE" \
  --arg updatedAt "$NOW" \
  '{
    disposableLocalPilot: true,
    projectId: $projectId,
    repo: $repo,
    baseBranch: $baseBranch,
    job: $job,
    lastSha: $gitSha,
    githubAuthMode: $githubAuthMode,
    updatedAt: $updatedAt
  }' > "$TMP_DIR/state.json" || fail_usage "could not render state JSON"

chmod 600 "$TMP_DIR/fixtures.json" "$TMP_DIR/state.json"
mv -f "$TMP_DIR/fixtures.json" "$OUTPUT_DIR/fixtures.json"
mv -f "$TMP_DIR/state.json" "$OUTPUT_DIR/state.json"
chmod 600 "$OUTPUT_DIR/fixtures.json" "$OUTPUT_DIR/state.json"

TOKEN_NOTE="token fields: absent"
if [ "$GITHUB_TOKEN_STATE" != "null" ] || [ "$JENKINS_TOKEN_STATE" != "null" ]; then
  TOKEN_NOTE="token fields: $REDACTED"
fi
log_line INFO "wrote pilot fixtures: $OUTPUT_DIR/fixtures.json (mode 0600; $TOKEN_NOTE)"
log_line INFO "wrote pilot state: $OUTPUT_DIR/state.json (mode 0600; $TOKEN_NOTE)"
