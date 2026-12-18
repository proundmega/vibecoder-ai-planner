#!/usr/bin/env bash
# Tracked-file credential hygiene check (fg-148 FR2/NFR2).
#
# Scans git-tracked files for committed env files, private keys and
# credential-shaped values while allowing synthetic test fixtures/fixture paths.
# Output contains only path/line/rule identifiers; matched values are never
# printed. Also validates example env defaults (App auth mode, ALLOW_PAT=false).
set -euo pipefail
umask 077

MAX_FINDINGS="${CREDENTIAL_HYGIENE_MAX_FINDINGS:-200}"
ROOT="${CREDENTIAL_HYGIENE_ROOT:-}"

usage() {
  cat <<'EOF'
Usage: scripts/check-credential-hygiene.sh [--root <dir>] [--max-findings <n>]

Scans git-tracked files for:
  - committed .env files (except .env.example)
  - private keys / private-key filenames
  - AWS, GitHub, OpenCode and Jenkins token assignments/values
  - unsafe example auth defaults (must be GITHUB_AUTH_MODE=app, ALLOW_PAT=false)

Test/fixture paths are allowed to contain synthetic tokens and private keys.
Only path:line: rule identifiers are printed; matched values are redacted.
Exits 0 when clean, 1 on findings, 2 on usage/tool errors.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root)
      [ "$#" -ge 2 ] && [ -n "$2" ] || { echo "error: --root requires a value" >&2; exit 2; }
      ROOT="$2"
      shift 2
      ;;
    --max-findings)
      [ "$#" -ge 2 ] && [ -n "$2" ] || { echo "error: --max-findings requires a value" >&2; exit 2; }
      MAX_FINDINGS="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

case "$MAX_FINDINGS" in
  ''|*[!0-9]*|0)
    echo "error: --max-findings/CREDENTIAL_HYGIENE_MAX_FINDINGS must be a positive integer" >&2
    exit 2
    ;;
esac
if [ "$MAX_FINDINGS" -gt 5000 ]; then
  MAX_FINDINGS=5000
fi

if [ -z "$ROOT" ]; then
  SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
  ROOT="$(git -C "$SCRIPT_DIR/.." rev-parse --show-toplevel 2>/dev/null || true)"
fi
if [ -z "$ROOT" ] || [ ! -d "$ROOT" ]; then
  echo "error: credential hygiene root is not a directory (pass --root)" >&2
  exit 2
fi
ROOT="$(cd -- "$ROOT" && pwd)"

for cmd in git grep awk sed; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "error: missing required command: $cmd" >&2; exit 2; }
done
if ! git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "error: credential hygiene root is not a git work tree: $ROOT" >&2
  exit 2
fi

TOTAL_FINDINGS=0
PRINTED_FINDINGS=0
SCANNED_FILES=0

record_finding() {
  local path="$1" line="$2" rule="$3"
  TOTAL_FINDINGS=$((TOTAL_FINDINGS + 1))
  if [ "$PRINTED_FINDINGS" -lt "$MAX_FINDINGS" ]; then
    # Never include the matched line/value: only path, line and rule.
    printf '%s:%s: %s\n' "$path" "$line" "$rule"
    PRINTED_FINDINGS=$((PRINTED_FINDINGS + 1))
  fi
}

is_test_fixture_path() {
  local path="$1" base="${1##*/}"
  case "$path" in
    __tests__/*|*/__tests__/*) return 0 ;;
    test/*|*/test/*|tests/*|*/tests/*) return 0 ;;
    fixtures/*|*/fixtures/*|fixture/*|*/fixture/*) return 0 ;;
    testdata/*|*/testdata/*) return 0 ;;
    cypress/*|*/cypress/*) return 0 ;;
    integration-test/*|*/integration-test/*) return 0 ;;
    backend/src/__tests__/*|agent/src/test/*) return 0 ;;
  esac
  case "$base" in
    *.test.js|*.test.ts|*.test.tsx|*.test.jsx|*.test.sh) return 0 ;;
    *.spec.js|*.spec.ts|*.spec.tsx|*.spec.jsx) return 0 ;;
    *.cy.js|*.cy.ts) return 0 ;;
    *Test.java|*Test.kt|*Test.java) return 0 ;;
  esac
  return 1
}

is_env_example_path() {
  local base="${1##*/}"
  case "$base" in
    .env.example|*.env.example) return 0 ;;
    *) return 1 ;;
  esac
}

is_placeholder_value() {
  local value="${1:-}" lower
  lower="$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')"
  case "$lower" in
    '') return 0 ;;
    *changeme*|*change-me*|*change-in-production*|*replace-with*|*replace_with*|*replace_me*|*replaceme*) return 0 ;;
    *example*|*placeholder*|*redacted*|*dummy*|*fake*|*sample*|*sentinel*) return 0 ;;
    *for-testing*|*testing-purposes*|*test-secret*|*test-key*|*test-token*) return 0 ;;
    your-*|your_*|your*) return 0 ;;
    *'...'*|*'<...>'*|*'***'*|*'{{'*|*'}}'*) return 0 ;;
    process.env*|os.environ*|os.getenv*|system.getenv*|env.*|this.*|props.*|config.*) return 0 ;;
    '$'*|'\$'*|https://*|http://*) return 0 ;;
    /run/*|/etc/*|/var/*|/home/*|/root/*|file:*|./*|../*) return 0 ;;
    *path/to*|*.pem|*.key|*.json) return 0 ;;
    *xxxx*|*000000000000*|*0123456789abcdef*) return 0 ;;
  esac
  return 1
}

extract_assignment_value() {
  local content="$1" value
  value="${content#*=}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value#\"}"
  value="${value#\'}"
  value="${value%\"}"
  value="${value%\'}"
  # Trim trailing punctuation/comment markers from simple literal assignments.
  value="${value%%;*}"
  value="${value%%[[:space:]]\#*}"
  printf '%s' "$value"
}

active_env_value() {
  local file="$1" key="$2" val
  val="$(awk -v key="$key" '
    {
      line = $0
      if (line ~ /^[[:space:]]*#/) next
      sub(/[[:space:]]*#.*$/, "", line)
      pos = index(line, "=")
      if (pos == 0) next
      name = substr(line, 1, pos - 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", name)
      if (name != key) next
      val = substr(line, pos + 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
      print val
      exit
    }
  ' "$file")"
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"
  printf '%s' "$val"
}

active_env_line() {
  local file="$1" key="$2"
  awk -v key="$key" '
    {
      line = $0
      if (line ~ /^[[:space:]]*#/) next
      sub(/[[:space:]]*#.*$/, "", line)
      pos = index(line, "=")
      if (pos == 0) next
      name = substr(line, 1, pos - 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", name)
      if (name == key) { print NR; exit }
    }
  ' "$file"
}

# ---------------------------------------------------------------------------
# Path-based rules (tracked files)
# ---------------------------------------------------------------------------
mapfile -t TRACKED_FILES < <(git -C "$ROOT" ls-files | sed '/^$/d')
for path in "${TRACKED_FILES[@]}"; do
  SCANNED_FILES=$((SCANNED_FILES + 1))
  base="${path##*/}"
  case "$base" in
    .env|.env.*)
      if ! is_env_example_path "$path"; then
        record_finding "$path" 0 "forbidden-env-file"
      fi
      ;;
    id_rsa|id_dsa|id_ecdsa|id_ed25519)
      record_finding "$path" 0 "private-key-file"
      ;;
  esac
done

# ---------------------------------------------------------------------------
# Content rules (skip synthetic test/fixture paths; always keep env default checks)
# ---------------------------------------------------------------------------
scan_token_rule() {
  local rule="$1" pattern="$2"
  shift 2
  local output match path rest line content
  output="$(git -C "$ROOT" grep -n -I -E "$@" -e "$pattern" -- 2>/dev/null || true)"
  [ -n "$output" ] || return 0
  while IFS= read -r match; do
    [ -n "$match" ] || continue
    path="${match%%:*}"
    rest="${match#*:}"
    line="${rest%%:*}"
    content="${rest#*:}"
    if is_test_fixture_path "$path"; then continue; fi
    case "$rule" in
      github-token|aws-access-key|opencode-token)
        record_finding "$path" "$line" "$rule"
        ;;
    esac
  done <<< "$output"
}

scan_token_rule github-token '(^|[^A-Za-z0-9_])(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})([^A-Za-z0-9_]|$)'
scan_token_rule aws-access-key '(^|[^A-Z0-9])(AKIA|ASIA)[A-Z0-9]{16}([^A-Z0-9]|$)'
scan_token_rule opencode-token '(^|[^A-Za-z0-9_])(oc_sk_[A-Za-z0-9_-]{16,}|oc_s[A-Za-z0-9_-]{20,})([^A-Za-z0-9_]|$)'

# Private keys: require the PEM header plus a base64 body line so detection
# regexes in source code and placeholders are not mistaken for committed keys.
PRIVATE_KEY_HEADER='-----BEGIN ([A-Z0-9]+ )?PRIVATE KEY-----|-----BEGIN PGP PRIVATE KEY BLOCK-----|---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----'
PRIVATE_OUTPUT="$(git -C "$ROOT" grep -n -I -E -e "$PRIVATE_KEY_HEADER" -- 2>/dev/null || true)"
if [ -n "$PRIVATE_OUTPUT" ]; then
  while IFS= read -r match; do
    [ -n "$match" ] || continue
    path="${match%%:*}"
    rest="${match#*:}"
    line="${rest%%:*}"
    if is_test_fixture_path "$path"; then continue; fi
    next_line=$((line + 1))
    body="$(sed -n "${next_line}p" "$ROOT/$path" 2>/dev/null || true)"
    if printf '%s' "$body" | grep -Eq '^[[:space:]]*[A-Za-z0-9+/=]{32,}[[:space:]]*$'; then
      record_finding "$path" "$line" "private-key"
    fi
  done <<< "$PRIVATE_OUTPUT"
fi

# Jenkins token assignments (dedicated rule for clarity).
JENKINS_ASSIGN="^[[:space:]]*(export[[:space:]]+)?JENKINS_(API_)?TOKEN[[:space:]]*=[[:space:]]*[\"']?[A-Za-z0-9_./+=-]{16,}[\"']?[[:space:]]*(#.*)?$"
JENKINS_OUTPUT="$(git -C "$ROOT" grep -n -I -E -i -e "$JENKINS_ASSIGN" -- 2>/dev/null || true)"
if [ -n "$JENKINS_OUTPUT" ]; then
  while IFS= read -r match; do
    [ -n "$match" ] || continue
    path="${match%%:*}"
    rest="${match#*:}"
    line="${rest%%:*}"
    content="${rest#*:}"
    if is_test_fixture_path "$path"; then continue; fi
    value="$(extract_assignment_value "$content")"
    if ! is_placeholder_value "$value"; then
      record_finding "$path" "$line" "jenkins-token"
    fi
  done <<< "$JENKINS_OUTPUT"
fi

# Generic sensitive assignment rule (tokens/secrets/passwords/API keys).
ASSIGN="^[[:space:]]*(export[[:space:]]+)?[A-Za-z0-9_]*(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY)[A-Za-z0-9_]*[[:space:]]*=[[:space:]]*[\"']?[A-Za-z0-9_./+=-]{16,}[\"']?[[:space:]]*(#.*)?$"
ASSIGN_OUTPUT="$(git -C "$ROOT" grep -n -I -E -i -e "$ASSIGN" -- 2>/dev/null || true)"
if [ -n "$ASSIGN_OUTPUT" ]; then
  while IFS= read -r match; do
    [ -n "$match" ] || continue
    path="${match%%:*}"
    rest="${match#*:}"
    line="${rest%%:*}"
    content="${rest#*:}"
    if is_test_fixture_path "$path"; then continue; fi
    if printf '%s' "$content" | grep -Eiq '(^|[^A-Za-z0-9_])JENKINS_(API_)?TOKEN[[:space:]]*='; then
      continue
    fi
    value="$(extract_assignment_value "$content")"
    if ! is_placeholder_value "$value"; then
      record_finding "$path" "$line" "credential-assignment"
    fi
  done <<< "$ASSIGN_OUTPUT"
fi

# ---------------------------------------------------------------------------
# Example env defaults: app mode + ALLOW_PAT=false active in required examples.
# ---------------------------------------------------------------------------
for env_example in .env.example backend/.env.example agent/.env.example; do
  env_path="$ROOT/$env_example"
  if [ ! -f "$env_path" ]; then
    record_finding "$env_example" 0 "example-auth-default"
    continue
  fi
  auth_mode="$(active_env_value "$env_path" GITHUB_AUTH_MODE || true)"
  auth_line="$(active_env_line "$env_path" GITHUB_AUTH_MODE || true)"
  if [ "$auth_mode" != "app" ] && [ "$auth_mode" != "APP" ]; then
    record_finding "$env_example" "${auth_line:-0}" "example-auth-default"
  fi
  allow_pat="$(active_env_value "$env_path" ALLOW_PAT || true)"
  allow_line="$(active_env_line "$env_path" ALLOW_PAT || true)"
  if [ "$(printf '%s' "$allow_pat" | tr '[:upper:]' '[:lower:]')" != "false" ]; then
    record_finding "$env_example" "${allow_line:-0}" "example-auth-default"
  fi
done

if [ "$TOTAL_FINDINGS" -gt 0 ]; then
  if [ "$TOTAL_FINDINGS" -gt "$PRINTED_FINDINGS" ]; then
    printf 'credential hygiene: %s finding(s); output limited to %s; matched values redacted\n' \
      "$TOTAL_FINDINGS" "$PRINTED_FINDINGS"
  else
    printf 'credential hygiene: %s finding(s); matched values redacted\n' "$TOTAL_FINDINGS"
  fi
  exit 1
fi

printf 'credential hygiene: clean (%s tracked files scanned; matched values never printed)\n' "$SCANNED_FILES"
