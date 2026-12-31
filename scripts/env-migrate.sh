#!/usr/bin/env bash
# fg-184: portable env template migration/diff tool for server and agent hosts.
# No env file is sourced or evaluated; raw values are preserved byte-for-byte.
set -euo pipefail
umask 077

if [ "${BASH_VERSINFO[0]:-0}" -lt 4 ]; then
  echo "error: env-migrate requires bash 4 or newer" >&2
  exit 2
fi

usage() {
  cat <<'USAGE'
Usage: env-migrate.sh [options]

Merge a new .env.example template into an existing .env file without losing
existing values. Preview is the default; nothing is written unless --write is
given.

Options:
  --template FILE   New env template (default: .env.example)
  --target FILE     Existing env file (default: .env)
  --diff            Include kept keys/values in preview output (values masked)
  --check           Exit 0 when up to date, 1 when template keys are missing, 2 on errors
  --write           Atomically write the migrated target (mode 0600) with a backup
  --no-backup       With --write, do not create a timestamped .bak file
  -h, --help        Show this help

Existing target values are preserved. New active template keys are added in
template order with comments; commented template examples stay comments.
Unknown target keys are preserved in a marked section. Secret-like values are
always masked in output.
USAGE
}

die() {
  local code="$1"; shift
  echo "error: $*" >&2
  exit "$code"
}

TEMPLATE=".env.example"
TARGET=".env"
WRITE=0
CHECK=0
SHOW_DIFF=0
BACKUP_ENABLED=1

while [ "$#" -gt 0 ]; do
  case "$1" in
    --template)
      [ "$#" -ge 2 ] && [ -n "$2" ] || die 2 "--template requires a file path"
      TEMPLATE="$2"
      shift 2
      ;;
    --target)
      [ "$#" -ge 2 ] && [ -n "$2" ] || die 2 "--target requires a file path"
      TARGET="$2"
      shift 2
      ;;
    --write) WRITE=1; shift ;;
    --check) CHECK=1; shift ;;
    --diff) SHOW_DIFF=1; shift ;;
    --no-backup) BACKUP_ENABLED=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die 2 "unknown argument: $1" ;;
  esac
done

if [ "$WRITE" -eq 1 ] && [ "$CHECK" -eq 1 ]; then
  die 2 "--write and --check are mutually exclusive"
fi

validate_regular_file() {
  local label="$1" path="$2"
  if [ -L "$path" ]; then
    die 2 "$label must not be a symlink: $path"
  fi
  [ -e "$path" ] || die 2 "$label not found: $path"
  [ -f "$path" ] || die 2 "$label must be a regular file: $path"
  [ -r "$path" ] || die 2 "$label is not readable: $path"
}

validate_regular_file "template" "$TEMPLATE"
validate_regular_file "target" "$TARGET"
if [ "$TEMPLATE" -ef "$TARGET" ]; then
  die 2 "template and target must be different files"
fi

# Global parser output used by parse_assignment/read loops.
PARSED_KEY=""
PARSED_VALUE=""

# Returns 0 for an active KEY=VALUE assignment, 1 for blank/comment, 2 invalid.
parse_assignment() {
  local line="$1"
  PARSED_KEY=""
  PARSED_VALUE=""
  if [[ "$line" =~ ^[[:space:]]*$ ]]; then
    return 1
  fi
  if [[ "$line" =~ ^[[:space:]]*# ]]; then
    return 1
  fi
  if [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$ ]]; then
    PARSED_KEY="${BASH_REMATCH[1]}"
    PARSED_VALUE="${BASH_REMATCH[2]}"
    return 0
  fi
  return 2
}

declare -A TEMPLATE_SEEN=() TEMPLATE_VALUE=() TEMPLATE_LINE=()
declare -A TARGET_SEEN=() TARGET_VALUE=() TARGET_LINE=()
TEMPLATE_LINES=()
TEMPLATE_ORDER=()
TARGET_ORDER=()
ADDED_ORDER=()
EXTRA_ORDER=()
KEPT_ORDER=()

# Parse template.
template_ln=0
while IFS= read -r line || [ -n "$line" ]; do
  template_ln=$((template_ln + 1))
  line="${line%$'\r'}"
  TEMPLATE_LINES+=("$line")
  parser_rc=0
  parse_assignment "$line" || parser_rc=$?
  if [ "$parser_rc" -eq 2 ]; then
    die 2 "invalid active line in template $TEMPLATE:$template_ln (expected KEY=VALUE or comment)"
  fi
  if [ "$parser_rc" -eq 0 ]; then
    key="$PARSED_KEY"
    if [ -n "${TEMPLATE_SEEN[$key]+x}" ]; then
      die 2 "duplicate active key $key in template $TEMPLATE:${TEMPLATE_LINE[$key]} and $TEMPLATE:$template_ln"
    fi
    TEMPLATE_SEEN["$key"]=1
    TEMPLATE_VALUE["$key"]="$PARSED_VALUE"
    TEMPLATE_LINE["$key"]=$template_ln
    TEMPLATE_ORDER+=("$key")
  fi
done < "$TEMPLATE"

# Parse target.
target_ln=0
while IFS= read -r line || [ -n "$line" ]; do
  target_ln=$((target_ln + 1))
  line="${line%$'\r'}"
  parser_rc=0
  parse_assignment "$line" || parser_rc=$?
  if [ "$parser_rc" -eq 2 ]; then
    die 2 "invalid active line in target $TARGET:$target_ln (expected KEY=VALUE or comment)"
  fi
  if [ "$parser_rc" -eq 0 ]; then
    key="$PARSED_KEY"
    if [ -n "${TARGET_SEEN[$key]+x}" ]; then
      die 2 "duplicate active key $key in target $TARGET:${TARGET_LINE[$key]} and $TARGET:$target_ln"
    fi
    TARGET_SEEN["$key"]=1
    TARGET_VALUE["$key"]="$PARSED_VALUE"
    TARGET_LINE["$key"]=$target_ln
    TARGET_ORDER+=("$key")
  fi
done < "$TARGET"

# Classify keys.
if [ "${#TEMPLATE_ORDER[@]}" -gt 0 ]; then
  for key in "${TEMPLATE_ORDER[@]}"; do
    if [ -n "${TARGET_SEEN[$key]+x}" ]; then
      KEPT_ORDER+=("$key")
    else
      ADDED_ORDER+=("$key")
    fi
  done
fi
if [ "${#TARGET_ORDER[@]}" -gt 0 ]; then
  for key in "${TARGET_ORDER[@]}"; do
    if [ -z "${TEMPLATE_SEEN[$key]+x}" ]; then
      EXTRA_ORDER+=("$key")
    fi
  done
fi

is_secret_key() {
  case "${1^^}" in
    *PASSWORD*|*PASSWD*|*SECRET*|*TOKEN*|*KEY*|*PRIVATE*|*CREDENTIAL*|*COOKIE*|*AUTH_HEADER*) return 0 ;;
  esac
  return 1
}

mask_value() {
  local key="$1" value="$2"
  if is_secret_key "$key"; then
    printf '[REDACTED]'
    return 0
  fi
  if [[ "$value" =~ [a-zA-Z][a-zA-Z0-9+.-]*://[^[:space:]]*@ ]]; then
    printf '[REDACTED]'
    return 0
  fi
  printf '%s' "$value"
}

print_key_list() {
  local first=1 key
  for key in "$@"; do
    if [ "$first" -eq 0 ]; then printf ', '; fi
    printf '%s' "$key"
    first=0
  done
}

print_preview() {
  printf 'env-migrate: template=%s target=%s\n' "$TEMPLATE" "$TARGET"
  if [ "${#ADDED_ORDER[@]}" -gt 0 ]; then
    printf 'Added from template (%d):\n' "${#ADDED_ORDER[@]}"
    for key in "${ADDED_ORDER[@]}"; do
      printf '  + %s=%s\n' "$key" "$(mask_value "$key" "${TEMPLATE_VALUE[$key]}")"
    done
  else
    printf 'Added from template: none\n'
  fi
  if [ "${#EXTRA_ORDER[@]}" -gt 0 ]; then
    printf 'Preserved keys not present in the current template (%d):\n' "${#EXTRA_ORDER[@]}"
    for key in "${EXTRA_ORDER[@]}"; do
      printf '  ! %s=%s\n' "$key" "$(mask_value "$key" "${TARGET_VALUE[$key]}")"
    done
  else
    printf 'Preserved keys not in template: none\n'
  fi
  printf 'Kept existing values: %d\n' "${#KEPT_ORDER[@]}"
  if [ "$SHOW_DIFF" -eq 1 ]; then
    if [ "${#KEPT_ORDER[@]}" -gt 0 ]; then
      printf 'Kept keys:\n'
      for key in "${KEPT_ORDER[@]}"; do
        printf '  ~ %s=%s\n' "$key" "$(mask_value "$key" "${TARGET_VALUE[$key]}")"
      done
    fi
  fi
}

if [ "$CHECK" -eq 1 ]; then
  if [ "${#ADDED_ORDER[@]}" -gt 0 ]; then
    printf 'env-migrate: target is missing %d key(s) from template: ' "${#ADDED_ORDER[@]}"
    print_key_list "${ADDED_ORDER[@]}"
    printf '\n'
    if [ "${#EXTRA_ORDER[@]}" -gt 0 ]; then
      printf 'env-migrate: preserved keys not in template: '
      print_key_list "${EXTRA_ORDER[@]}"
      printf '\n'
    fi
    exit 1
  fi
  printf 'env-migrate: env file is up to date with template\n'
  if [ "${#EXTRA_ORDER[@]}" -gt 0 ]; then
    printf 'env-migrate: preserved keys not in template: '
    print_key_list "${EXTRA_ORDER[@]}"
    printf '\n'
  fi
  exit 0
fi

if [ "$WRITE" -eq 0 ]; then
  print_preview
  printf 'No changes written. Re-run with --write to apply.\n'
  exit 0
fi

if [ "${#ADDED_ORDER[@]}" -eq 0 ]; then
  printf 'env-migrate: already up to date; no changes written\n'
  if [ "${#EXTRA_ORDER[@]}" -gt 0 ]; then
    printf 'env-migrate: preserved keys not in template: '
    print_key_list "${EXTRA_ORDER[@]}"
    printf '\n'
  fi
  exit 0
fi

TMP_OUTPUT=""
cleanup() {
  if [ -n "${TMP_OUTPUT:-}" ] && [ -e "$TMP_OUTPUT" ]; then
    rm -f -- "$TMP_OUTPUT" || true
  fi
}
trap cleanup EXIT

write_output() {
  local line key parser_rc prefix
  if [ "${#TEMPLATE_LINES[@]}" -gt 0 ]; then
    for line in "${TEMPLATE_LINES[@]}"; do
      parser_rc=0
      parse_assignment "$line" || parser_rc=$?
      if [ "$parser_rc" -eq 0 ]; then
        key="$PARSED_KEY"
        if [ -n "${TARGET_SEEN[$key]+x}" ]; then
          prefix="${line%%=*}="
          printf '%s%s\n' "$prefix" "${TARGET_VALUE[$key]}"
        else
          printf '%s\n' "$line"
        fi
      else
        printf '%s\n' "$line"
      fi
    done
  fi
  if [ "${#EXTRA_ORDER[@]}" -gt 0 ]; then
    printf '\n# Preserved keys not present in the current template (review before removing).\n'
    printf '# Kept from the previous env file so no existing setting is lost.\n'
    for key in "${EXTRA_ORDER[@]}"; do
      printf '%s=%s\n' "$key" "${TARGET_VALUE[$key]}"
    done
  fi
}

TARGET_DIR="$(dirname -- "$TARGET")"
TARGET_BASE="$(basename -- "$TARGET")"
if ! TMP_OUTPUT="$(mktemp "$TARGET_DIR/.${TARGET_BASE}.tmp.XXXXXX" 2>/dev/null)"; then
  TMP_OUTPUT=""
  die 2 "cannot create temporary file in target directory: $TARGET_DIR"
fi

if ! write_output > "$TMP_OUTPUT"; then
  die 2 "failed to write temporary env file for $TARGET"
fi
if ! chmod 600 "$TMP_OUTPUT"; then
  die 2 "failed to set permissions on temporary env file"
fi

BACKUP_PATH=""
if [ "$BACKUP_ENABLED" -eq 1 ]; then
  backup_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  BACKUP_PATH="${TARGET}.bak.${backup_stamp}"
  backup_suffix=1
  while [ -e "$BACKUP_PATH" ]; do
    BACKUP_PATH="${TARGET}.bak.${backup_stamp}.${backup_suffix}"
    backup_suffix=$((backup_suffix + 1))
  done
  # Create the backup at mode 0600 from the start (umask 077 + noclobber);
  # do not preserve a possibly permissive mode from the previous target.
  if ! (umask 077; set -C; : > "$BACKUP_PATH") 2>/dev/null; then
    BACKUP_PATH=""
    die 2 "failed to create backup for $TARGET"
  fi
  if ! cat -- "$TARGET" > "$BACKUP_PATH"; then
    rm -f -- "$BACKUP_PATH" || true
    BACKUP_PATH=""
    die 2 "failed to copy backup for $TARGET"
  fi
fi

if ! mv -f -- "$TMP_OUTPUT" "$TARGET"; then
  die 2 "failed to replace target env file: $TARGET"
fi
TMP_OUTPUT=""

print_preview
if [ -n "$BACKUP_PATH" ]; then
  printf 'Wrote %s (backup: %s)\n' "$TARGET" "$BACKUP_PATH"
else
  printf 'Wrote %s (no backup requested)\n' "$TARGET"
fi
exit 0
