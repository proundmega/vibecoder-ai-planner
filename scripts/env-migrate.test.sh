#!/usr/bin/env bash
# Hermetic tests for fg-184 env migration tool (FR1, FR2, NFR1).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TOOL="$SCRIPT_DIR/env-migrate.sh"
TMP="$(mktemp -d)"
trap 'chmod -R u+rwX "$TMP" 2>/dev/null || true; rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }

OUT="$TMP/last.out"
ERR="$TMP/last.err"
LAST_CODE=0
run_capture() {
  set +e
  "$@" >"$OUT" 2>"$ERR"
  LAST_CODE=$?
  set -e
}
assert_ok() { # name condition-command...
  local name="$1"; shift
  if "$@"; then pass "$name"; else fail "$name (out: $(cat "$OUT" 2>/dev/null) err: $(cat "$ERR" 2>/dev/null))"; fi
}
assert_code() { # name expected
  local name="$1" expected="$2"
  if [ "$LAST_CODE" -eq "$expected" ]; then pass "$name"; else fail "$name (expected exit $expected, got $LAST_CODE; err: $(cat "$ERR" 2>/dev/null))"; fi
}
assert_contains() { # name file needle
  local name="$1" file="$2" needle="$3"
  if grep -Fq -- "$needle" "$file"; then pass "$name"; else fail "$name (missing: $needle)"; fi
}
assert_not_contains() { # name file needle
  local name="$1" file="$2" needle="$3"
  if grep -Fq -- "$needle" "$file"; then fail "$name (unexpected: $needle)"; else pass "$name"; fi
}
assert_line() { # name file exact-line
  local name="$1" file="$2" line="$3"
  if grep -Fxq -- "$line" "$file"; then pass "$name"; else fail "$name (missing line: $line)"; fi
}
assert_not_line() { # name file exact-line
  local name="$1" file="$2" line="$3"
  if grep -Fxq -- "$line" "$file"; then fail "$name (unexpected line: $line)"; else pass "$name"; fi
}
sha() { sha256sum "$1" | awk '{print $1}'; }
count_backups() {
  local n=0 f
  for f in "$TMP/main/backup"/.env.bak.*; do
    [ -e "$f" ] && n=$((n + 1))
  done
  printf '%s' "$n"
}

# ---------------------------------------------------------------------------
# Syntax and CLI basics
# ---------------------------------------------------------------------------
if bash -n "$TOOL"; then pass "env-migrate.sh syntax is valid"; else fail "env-migrate.sh syntax is valid"; fi
run_capture bash "$TOOL" --help
assert_code "FR2 --help exits 0" 0
assert_contains "FR2 --help documents template/target/write/check" "$OUT" "--write"
run_capture bash "$TOOL" --unknown-flag
assert_code "FR2 unknown flag exits 2" 2

# ---------------------------------------------------------------------------
# FR1: merge preserves values, adds template keys/comments, preserves extras,
# idempotent; FR2 preview/check/diff; NFR1 masking/backups/mode.
# ---------------------------------------------------------------------------
MAIN="$TMP/main"
mkdir -p "$MAIN/backup"
TPL="$MAIN/.env.example"
TGT="$MAIN/backup/.env"
cat > "$TPL" <<'ENV'
# Example header comment
FIRST=template-first
# Section comment for new flag
NEW_FLAG=default-new
NEW_PASSWORD=template-secret-value
# Optional example only:
# OPTIONAL_KEY=commented
EMPTY=template-empty
SECOND=template-second
ENV
cat > "$TGT" <<'ENV'
# Old custom comment should not replace template documentation
FIRST=custom-first
COMPLEX="a=b # c with spaces"
SECOND='spaced value'
EMPTY=
MY_SECRET=secret-sentinel-existing
DATABASE_URL=postgresql://user:secret-sentinel-url@db.example/vibecode
REDIS_URL=redis://:secret-sentinel-redis@redis:6379
CACHE_URL=https://secret-sentinel-token@example.com/x
DSN=postgres://user:secret-sentinel-slash/ss@host/db
UNKNOWN_VAL=keep me raw
# trailing old comment
ENV
printf 'EVIL=$(touch "%s/pwned")\n' "$TMP" >> "$TGT"
chmod 644 "$TGT"
ORIG_HASH="$(sha "$TGT")"
ORIG_BACKUP="$MAIN/orig.env"
cp "$TGT" "$ORIG_BACKUP"

# Default preview: no writes, diff status, new key shown, secrets masked.
run_capture bash "$TOOL" --template "$TPL" --target "$TGT" --diff
assert_code "FR2 preview exits 0" 0
assert_ok "FR2 preview leaves target unchanged" test "$(sha "$TGT")" = "$ORIG_HASH"
assert_contains "FR2 preview lists added key" "$OUT" "+ NEW_FLAG=default-new"
assert_contains "FR2 preview lists preserved extra" "$OUT" "! UNKNOWN_VAL="
assert_contains "FR2 --diff lists kept key" "$OUT" "~ FIRST=custom-first"
assert_contains "NFR1 preview masks secret-like added values" "$OUT" "[REDACTED]"
for sentinel in secret-sentinel-existing secret-sentinel-url secret-sentinel-redis secret-sentinel-token secret-sentinel-slash template-secret-value; do
  assert_not_contains "NFR1 preview does not expose $sentinel" "$OUT" "$sentinel"
  assert_not_contains "NFR1 preview stderr does not expose $sentinel" "$ERR" "$sentinel"
done
assert_ok "NFR1 preview does not evaluate target values" test ! -e "$TMP/pwned"

# --check exits 1 when template keys are missing and leaves target unchanged.
run_capture bash "$TOOL" --template "$TPL" --target "$TGT" --check
assert_code "FR2 --check reports missing keys with exit 1" 1
assert_ok "FR2 --check leaves target unchanged" test "$(sha "$TGT")" = "$ORIG_HASH"
assert_not_contains "NFR1 --check masks secrets" "$OUT" "secret-sentinel-existing"

# --write performs atomic migration, preserves raw values and comments.
run_capture bash "$TOOL" --template "$TPL" --target "$TGT" --write
assert_code "FR2 --write exits 0" 0
assert_ok "FR1 existing FIRST value preserved" grep -Fxq "FIRST=custom-first" "$TGT"
assert_ok "FR1 quoted complex value preserved raw" grep -Fxq 'COMPLEX="a=b # c with spaces"' "$TGT"
assert_ok "FR1 quoted spaced value preserved raw" grep -Fxq "SECOND='spaced value'" "$TGT"
assert_ok "FR1 explicit empty value preserved" grep -Fxq "EMPTY=" "$TGT"
assert_ok "FR1 literal command substitution preserved without eval" grep -Fxq 'EVIL=$(touch "'"$TMP"'/pwned")' "$TGT"
assert_ok "NFR1 --write does not evaluate target values" test ! -e "$TMP/pwned"
assert_ok "FR1 unknown key preserved" grep -Fxq "UNKNOWN_VAL=keep me raw" "$TGT"
assert_ok "FR1 existing secret preserved in file" grep -Fxq "MY_SECRET=secret-sentinel-existing" "$TGT"
assert_ok "FR1 password-only URL userinfo preserved raw in file" grep -Fxq "REDIS_URL=redis://:secret-sentinel-redis@redis:6379" "$TGT"
assert_ok "FR1 token-only URL userinfo preserved raw in file" grep -Fxq "CACHE_URL=https://secret-sentinel-token@example.com/x" "$TGT"
assert_ok "FR1 slash-password URL userinfo preserved raw in file" grep -Fxq "DSN=postgres://user:secret-sentinel-slash/ss@host/db" "$TGT"
assert_line "FR1 new template key added" "$TGT" "NEW_FLAG=default-new"
assert_line "FR1 new secret template key added" "$TGT" "NEW_PASSWORD=template-secret-value"
assert_line "FR1 template comment preserved" "$TGT" "# Example header comment"
assert_line "FR1 template section comment preserved" "$TGT" "# Section comment for new flag"
assert_not_line "FR2 commented template optional key is not activated" "$TGT" "OPTIONAL_KEY=commented"
assert_line "FR1 commented template example kept as comment" "$TGT" "# OPTIONAL_KEY=commented"
assert_contains "FR1 preserved unknown keys section marked" "$TGT" "Preserved keys not present in the current template"
assert_contains "FR1 unknown section has secret" "$TGT" "MY_SECRET=secret-sentinel-existing"
assert_ok "NFR1 --write sets target mode 0600" test "$(stat -c %a "$TGT")" = 600
assert_contains "FR2 --write summary masks template secret" "$OUT" "[REDACTED]"
for sentinel in secret-sentinel-existing secret-sentinel-url secret-sentinel-redis secret-sentinel-token secret-sentinel-slash template-secret-value; do
  assert_not_contains "NFR1 --write does not expose $sentinel" "$OUT" "$sentinel"
done

# Backup created, mode 0600, exact previous content.
BACKUP_COUNT="$(count_backups)"
assert_ok "FR2 --write creates one backup" test "$BACKUP_COUNT" -eq 1
BACKUP_FILE="$(compgen -G "$TMP/main/backup/.env.bak.*" | head -1)"
assert_ok "FR2 backup matches previous target" cmp -s "$BACKUP_FILE" "$ORIG_BACKUP"
assert_ok "NFR1 backup mode is 0600" test "$(stat -c %a "$BACKUP_FILE")" = 600

# Idempotent second write: no content change, no new backup, check exits 0.
MIGRATED_HASH="$(sha "$TGT")"
run_capture bash "$TOOL" --template "$TPL" --target "$TGT" --write
assert_code "FR1 second --write exits 0" 0
assert_ok "FR1 second --write is idempotent" test "$(sha "$TGT")" = "$MIGRATED_HASH"
assert_ok "FR1 second --write does not create another backup" test "$(count_backups)" -eq "$BACKUP_COUNT"
run_capture bash "$TOOL" --template "$TPL" --target "$TGT" --check
assert_code "FR2 --check exits 0 after migration" 0

# Extra-only target: no missing template keys means --write is a no-op and creates no backup.
EXTRA_ONLY="$TMP/extra-only"
mkdir -p "$EXTRA_ONLY"
printf 'A=1\nEXTRA_ONLY_KEY=keep\n' > "$EXTRA_ONLY/.env.example"
printf 'A=2\nEXTRA_ONLY_KEY=keep\n' > "$EXTRA_ONLY/.env"
cp "$EXTRA_ONLY/.env" "$EXTRA_ONLY/before"
run_capture bash "$TOOL" --template "$EXTRA_ONLY/.env.example" --target "$EXTRA_ONLY/.env" --write
assert_code "FR1 extra-only --write exits 0" 0
assert_contains "FR1 extra-only --write reports already up to date" "$OUT" "already up to date"
assert_ok "FR1 extra-only --write leaves target unchanged" cmp -s "$EXTRA_ONLY/.env" "$EXTRA_ONLY/before"
if compgen -G "$EXTRA_ONLY/.env.bak.*" >/dev/null; then fail "FR1 extra-only --write creates no backup"; else pass "FR1 extra-only --write creates no backup"; fi

# --no-backup and defaults (.env.example -> .env).
DEFAULTS="$TMP/defaults"
mkdir -p "$DEFAULTS"
cp "$TPL" "$DEFAULTS/.env.example"
printf 'FIRST=from-defaults\n' > "$DEFAULTS/.env"
run_capture bash -c "cd '$DEFAULTS' && bash '$TOOL' --write --no-backup"
assert_code "FR1 default template/target paths work" 0
assert_line "FR1 default path migrates added key" "$DEFAULTS/.env" "NEW_FLAG=default-new"
if compgen -G "$DEFAULTS/.env.bak.*" >/dev/null; then fail "FR2 --no-backup skips backup"; else pass "FR2 --no-backup skips backup"; fi
assert_ok "FR2 --write default target mode 0600" test "$(stat -c %a "$DEFAULTS/.env")" = 600
assert_not_contains "NFR1 default preview/write output masks secret" "$OUT" "template-secret-value"

# ---------------------------------------------------------------------------
# FR2/NFR1 failure cases and fail-closed behavior.
# ---------------------------------------------------------------------------
FAIL_DIR="$TMP/fail"
mkdir -p "$FAIL_DIR"
printf 'A=1\n' > "$FAIL_DIR/tpl"
printf 'A=2\n' > "$FAIL_DIR/target"
cp "$FAIL_DIR/target" "$FAIL_DIR/target.orig"

run_capture bash "$TOOL" --template "$FAIL_DIR/missing" --target "$FAIL_DIR/target" --write
assert_code "FR2 missing template exits 2" 2
assert_ok "FR2 missing template leaves target unchanged" cmp -s "$FAIL_DIR/target" "$FAIL_DIR/target.orig"

run_capture bash "$TOOL" --template "$FAIL_DIR/tpl" --target "$FAIL_DIR/missing" --write
assert_code "FR2 missing target exits 2" 2

run_capture bash "$TOOL" --template "$FAIL_DIR/tpl" --target "$FAIL_DIR/tpl" --write
assert_code "FR2 same template/target exits 2" 2

printf 'A=1\nA=2\n' > "$FAIL_DIR/dup-tpl"
run_capture bash "$TOOL" --template "$FAIL_DIR/dup-tpl" --target "$FAIL_DIR/target" --write
assert_code "FR2 duplicate template key exits 2" 2
assert_contains "FR2 duplicate template key names key and lines" "$ERR" "duplicate active key A"
assert_ok "FR2 duplicate template key leaves target unchanged" cmp -s "$FAIL_DIR/target" "$FAIL_DIR/target.orig"

printf 'A=1\nA=2\n' > "$FAIL_DIR/dup-target"
cp "$FAIL_DIR/dup-target" "$FAIL_DIR/dup-target.orig"
run_capture bash "$TOOL" --template "$FAIL_DIR/tpl" --target "$FAIL_DIR/dup-target" --write
assert_code "FR2 duplicate target key exits 2" 2
assert_ok "FR2 duplicate target key leaves target unchanged" cmp -s "$FAIL_DIR/dup-target" "$FAIL_DIR/dup-target.orig"

printf 'export A=1\n' > "$FAIL_DIR/invalid-target"
cp "$FAIL_DIR/invalid-target" "$FAIL_DIR/invalid-target.orig"
run_capture bash "$TOOL" --template "$FAIL_DIR/tpl" --target "$FAIL_DIR/invalid-target" --write
assert_code "FR2 unsupported active line exits 2" 2
assert_contains "FR2 unsupported active line reports file:line" "$ERR" "invalid-target:1"
assert_ok "FR2 invalid target unchanged" cmp -s "$FAIL_DIR/invalid-target" "$FAIL_DIR/invalid-target.orig"

ln -s "$FAIL_DIR/target" "$FAIL_DIR/target-link"
run_capture bash "$TOOL" --template "$FAIL_DIR/tpl" --target "$FAIL_DIR/target-link" --write
assert_code "NFR1 symlink target rejected with exit 2" 2
assert_ok "NFR1 symlink target unchanged" cmp -s "$FAIL_DIR/target" "$FAIL_DIR/target.orig"

ln -s "$FAIL_DIR/tpl" "$FAIL_DIR/tpl-link"
run_capture bash "$TOOL" --template "$FAIL_DIR/tpl-link" --target "$FAIL_DIR/target" --write
assert_code "NFR1 symlink template rejected with exit 2" 2

# Unwritable directory: write fails closed and leaves no temp file behind.
if [ "$(id -u)" -ne 0 ]; then
  RO="$FAIL_DIR/readonly"
  mkdir -p "$RO"
  cp "$FAIL_DIR/target.orig" "$RO/.env"
  printf 'A=1\nB=2\n' > "$RO/.env.example"
  chmod 500 "$RO"
  run_capture bash "$TOOL" --template "$RO/.env.example" --target "$RO/.env" --write
  assert_code "NFR1 unwritable target directory exits 2" 2
  chmod 700 "$RO"
  assert_ok "NFR1 failed write leaves target unchanged" cmp -s "$RO/.env" "$FAIL_DIR/target.orig"
  if compgen -G "$RO/.*.tmp.*" >/dev/null || compgen -G "$RO/.env.tmp.*" >/dev/null; then fail "NFR1 failed write leaves no temp file"; else pass "NFR1 failed write leaves no temp file"; fi
fi

# Post-mktemp failure: fake chmod failure must clean the temp file and leave target/backups untouched.
FAKEBIN="$TMP/fakebin"
mkdir -p "$FAKEBIN"
printf '#!/usr/bin/env bash\nexit 1\n' > "$FAKEBIN/chmod"
chmod +x "$FAKEBIN/chmod"
CHMOD_FAIL_DIR="$TMP/chmod-fail"
mkdir -p "$CHMOD_FAIL_DIR"
printf 'A=1\nB=2\n' > "$CHMOD_FAIL_DIR/tpl"
printf 'A=2\n' > "$CHMOD_FAIL_DIR/target"
cp "$CHMOD_FAIL_DIR/target" "$CHMOD_FAIL_DIR/target.orig"
run_capture env PATH="$FAKEBIN:$PATH" bash "$TOOL" --template "$CHMOD_FAIL_DIR/tpl" --target "$CHMOD_FAIL_DIR/target" --write
assert_code "NFR1 temp permission failure exits 2" 2
assert_ok "NFR1 temp permission failure leaves target unchanged" cmp -s "$CHMOD_FAIL_DIR/target" "$CHMOD_FAIL_DIR/target.orig"
if compgen -G "$CHMOD_FAIL_DIR/.target.tmp.*" >/dev/null; then fail "NFR1 temp permission failure cleans temp file"; else pass "NFR1 temp permission failure cleans temp file"; fi
if compgen -G "$CHMOD_FAIL_DIR/target.bak.*" >/dev/null; then fail "NFR1 temp permission failure creates no backup"; else pass "NFR1 temp permission failure creates no backup"; fi

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
