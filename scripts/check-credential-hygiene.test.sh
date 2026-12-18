#!/usr/bin/env bash
# Hermetic tests for fg-148 credential hardening: hygiene scanner, example
# defaults, rotation/checklist docs and the disposable pilot fixture writer.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
HYGIENE="$SCRIPT_DIR/check-credential-hygiene.sh"
FIXTURES="$SCRIPT_DIR/jenkins/write-pilot-fixtures.sh"
VERIFY_LOCAL="$SCRIPT_DIR/verify-local.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'ok - %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }

out_file="$TMP/last.out"
run_capture() {
  set +e
  "$@" >"$out_file" 2>&1
  LAST_CODE=$?
  set -e
}

# ---------------------------------------------------------------------------
# Syntax
# ---------------------------------------------------------------------------
for script in "$HYGIENE" "$FIXTURES" "$VERIFY_LOCAL"; do
  name="${script##*/}"
  if bash -n "$script"; then pass "$name syntax is valid"; else fail "$name syntax is valid"; fi
done

# ---------------------------------------------------------------------------
# Temp repo helpers
# ---------------------------------------------------------------------------
write_safe_examples() {
  local repo="$1"
  mkdir -p "$repo/backend" "$repo/agent"
  cat > "$repo/.env.example" <<'EOF'
GITHUB_AUTH_MODE=app
ALLOW_PAT=false
# Local-development-only PAT opt-in:
# GITHUB_AUTH_MODE=pat
# ALLOW_PAT=true
JWT_SECRET=super-secret-key-change-in-production-use-envsubst
EOF
  cat > "$repo/backend/.env.example" <<'EOF'
GITHUB_AUTH_MODE=app
ALLOW_PAT=false
# ALLOW_PAT=true
JENKINS_TOKEN=replace-with-service-api-token
EOF
  cat > "$repo/agent/.env.example" <<'EOF'
GITHUB_AUTH_MODE=app
ALLOW_PAT=false
# GITHUB_TOKEN=ghp_...
EOF
  printf 'safe documentation\n' > "$repo/README.md"
  git -C "$repo" add -A
}

make_repo() {
  local repo="$1"
  rm -rf "$repo"
  mkdir -p "$repo"
  git -C "$repo" init -q
  write_safe_examples "$repo"
  git -C "$repo" -c user.name=test -c user.email=test@example.com commit -qm init
}

commit_file() {
  local repo="$1" rel="$2" content="$3"
  mkdir -p "$repo/$(dirname "$rel")"
  printf '%s' "$content" > "$repo/$rel"
  git -C "$repo" add "$rel"
}

# ---------------------------------------------------------------------------
# FR2/NFR2: clean repo and synthetic test-fixture allowlist
# ---------------------------------------------------------------------------
REPO="$TMP/clean"
make_repo "$REPO"
FAKE_GH_TOKEN="ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
mkdir -p "$REPO/tests/fixtures"
printf '%s\n' "const token = '$FAKE_GH_TOKEN';" > "$REPO/tests/sample.test.js"
printf '%s\n%s\n%s\n' '-----BEGIN PRIVATE KEY-----' 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDMgPTh' '-----END PRIVATE KEY-----' > "$REPO/tests/fixtures/key.pem"
git -C "$REPO" add -A
git -C "$REPO" -c user.name=test -c user.email=test@example.com commit -qm fixtures
run_capture bash "$HYGIENE" --root "$REPO"
if [ "$LAST_CODE" -eq 0 ] && grep -Fq 'credential hygiene: clean' "$out_file" \
  && ! grep -Fq "$FAKE_GH_TOKEN" "$out_file"; then
  pass "FR2 clean repo passes and synthetic test fixture tokens/keys are allowed"
else
  fail "FR2 clean repo/fixture allowlist (exit $LAST_CODE, out: $(cat "$out_file"))"
fi

# ---------------------------------------------------------------------------
# FR2: committed env file and private key findings
# ---------------------------------------------------------------------------
commit_file "$REPO" ".env.local" "POSTGRES_PASSWORD=local-secret\n"
run_capture bash "$HYGIENE" --root "$REPO"
if [ "$LAST_CODE" -eq 1 ] && grep -Fq '.env.local:0: forbidden-env-file' "$out_file" \
  && ! grep -Fq 'local-secret' "$out_file"; then
  pass "FR2 committed .env file is rejected by path rule without content leakage"
else
  fail "FR2 committed env file (exit $LAST_CODE, out: $(cat "$out_file"))"
fi

REPO_KEY="$TMP/private-key"
make_repo "$REPO_KEY"
KEY_BODY="MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDMgPTh"
commit_file "$REPO_KEY" "config/server.pem" "-----BEGIN PRIVATE KEY-----
$KEY_BODY
-----END PRIVATE KEY-----
"
run_capture bash "$HYGIENE" --root "$REPO_KEY"
if [ "$LAST_CODE" -eq 1 ] && grep -Fq 'config/server.pem:1: private-key' "$out_file" \
  && ! grep -Fq "$KEY_BODY" "$out_file"; then
  pass "FR2 committed private key fails closed with redacted output"
else
  fail "FR2 private key finding (exit $LAST_CODE, out: $(cat "$out_file"))"
fi

# ---------------------------------------------------------------------------
# FR2/NFR2: token-shaped patterns and generic sensitive assignments
# ---------------------------------------------------------------------------
REPO_TOKENS="$TMP/tokens"
make_repo "$REPO_TOKENS"
AWS_VALUE="AKIAABCDEFGHIJKLMNOP"
GH_VALUE="ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
OC_VALUE="oc_sk_AbCdEfGhIjKlMnOpQrStUvWx"
JENKINS_VALUE="a1b2c3d4e5f60718293a4b5c6d7e8f90"
SECRET_VALUE="Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0"
commit_file "$REPO_TOKENS" "config/credentials.txt" "AWS_ACCESS_KEY_ID=$AWS_VALUE
GITHUB_TOKEN=$GH_VALUE
OPENCODE_KEY=$OC_VALUE
JENKINS_TOKEN=$JENKINS_VALUE
SERVICE_SECRET=$SECRET_VALUE
"
run_capture bash "$HYGIENE" --root "$REPO_TOKENS"
if [ "$LAST_CODE" -eq 1 ] \
  && grep -Fq 'config/credentials.txt:1: aws-access-key' "$out_file" \
  && grep -Fq 'config/credentials.txt:2: github-token' "$out_file" \
  && grep -Fq 'config/credentials.txt:3: opencode-token' "$out_file" \
  && grep -Fq 'config/credentials.txt:4: jenkins-token' "$out_file" \
  && grep -Fq 'config/credentials.txt:5: credential-assignment' "$out_file" \
  && ! grep -Fq "$AWS_VALUE" "$out_file" && ! grep -Fq "$GH_VALUE" "$out_file" \
  && ! grep -Fq "$OC_VALUE" "$out_file" && ! grep -Fq "$JENKINS_VALUE" "$out_file" \
  && ! grep -Fq "$SECRET_VALUE" "$out_file"; then
  pass "FR2/NFR2 AWS/GitHub/OpenCode/Jenkins token and secret assignments fail with values redacted"
else
  fail "FR2 token patterns (exit $LAST_CODE, out: $(cat "$out_file"))"
fi

# ---------------------------------------------------------------------------
# FR2: bounded output and example default validation
# ---------------------------------------------------------------------------
REPO_MANY="$TMP/many"
make_repo "$REPO_MANY"
mkdir -p "$REPO_MANY/config"
{
  for i in 1 2 3 4 5; do
    printf 'token_%s=ghp_AbCdEfGhIjKlMnOpQrStUvWxYz01234%s\n' "$i" "$i"
  done
} > "$REPO_MANY/config/many.txt"
git -C "$REPO_MANY" add -A
run_capture env CREDENTIAL_HYGIENE_MAX_FINDINGS=3 bash "$HYGIENE" --root "$REPO_MANY"
if [ "$LAST_CODE" -eq 1 ] && [ "$(grep -c 'github-token' "$out_file")" -eq 3 ] \
  && grep -Fq 'output limited to 3' "$out_file" \
  && ! grep -Eq 'ghp_AbCdEf' "$out_file"; then
  pass "NFR2 finding output is bounded and never contains matched values"
else
  fail "NFR2 bounded output (exit $LAST_CODE, out: $(cat "$out_file"))"
fi

REPO_BAD_ENV="$TMP/bad-env"
make_repo "$REPO_BAD_ENV"
cat > "$REPO_BAD_ENV/.env.example" <<'EOF'
GITHUB_AUTH_MODE=pat
ALLOW_PAT=true
EOF
git -C "$REPO_BAD_ENV" add -A
run_capture bash "$HYGIENE" --root "$REPO_BAD_ENV"
if [ "$LAST_CODE" -eq 1 ] && grep -Fq '.env.example:1: example-auth-default' "$out_file" \
  && grep -Fq '.env.example:2: example-auth-default' "$out_file"; then
  pass "FR2 unsafe active example auth defaults fail validation"
else
  fail "FR2 example auth defaults (exit $LAST_CODE, out: $(cat "$out_file"))"
fi

# ---------------------------------------------------------------------------
# FR1/FR3/NFR1: tracked config defaults and docs/rotation checklist
# ---------------------------------------------------------------------------
if grep -Fxq 'GITHUB_AUTH_MODE=app' "$ROOT/.env.example" \
  && grep -Fxq 'ALLOW_PAT=false' "$ROOT/.env.example" \
  && grep -Fxq 'GITHUB_AUTH_MODE=app' "$ROOT/backend/.env.example" \
  && grep -Fxq 'ALLOW_PAT=false' "$ROOT/backend/.env.example" \
  && grep -Fxq 'GITHUB_AUTH_MODE=app' "$ROOT/agent/.env.example" \
  && grep -Fxq 'ALLOW_PAT=false' "$ROOT/agent/.env.example" \
  && grep -Fq 'GITHUB_AUTH_MODE=pat' "$ROOT/.env.example" \
  && grep -Fq 'GITHUB_AUTH_MODE=${GITHUB_AUTH_MODE:-app}' "$ROOT/docker-compose.override.yml" \
  && grep -Fq 'ALLOW_PAT=${ALLOW_PAT:-false}' "$ROOT/docker-compose.override.yml" \
  && grep -Fq 'check-credential-hygiene.sh' "$ROOT/scripts/verify-local.sh"; then
  pass "FR1 example env files and local Compose default to App mode with ALLOW_PAT=false; hygiene wired to verify-local"
else
  fail "FR1 env/config defaults or verify-local wiring"
fi

README="$ROOT/README.md"
AGENTS="$ROOT/AGENTS.md"
RUNBOOK="$ROOT/planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md"
if grep -Fq 'Credential hygiene and rotation' "$README" \
  && grep -Fq 'GITHUB_AUTH_MODE=app' "$README" \
  && grep -Fq 'ALLOW_PAT=false' "$README" \
  && grep -Fq 'local-development-only' "$README" \
  && grep -Fq 'per-project Jenkins service account' "$README" \
  && grep -Fq 'check-credential-hygiene.sh' "$README" \
  && grep -Fq 'write-pilot-fixtures.sh' "$README" \
  && grep -Fq 'dedicated per-project Jenkins service account' "$AGENTS" \
  && grep -Fq 'least privilege' "$AGENTS" \
  && grep -Fq 'ALLOW_PAT=false' "$AGENTS" \
  && grep -Fq 'check-credential-hygiene.sh' "$AGENTS"; then
  pass "FR1/FR3 README and AGENTS document App defaults, least-privilege Jenkins service accounts and hygiene/rotation"
else
  fail "FR1 README/AGENTS docs"
fi

if grep -Fq 'Credential hardening (fg-148)' "$RUNBOOK" \
  && grep -Fq 'Dedicated per-project Jenkins service account' "$RUNBOOK" \
  && grep -Fq 'Overall/Read' "$RUNBOOK" \
  && grep -Fq 'Job/Read' "$RUNBOOK" \
  && grep -Fq 'Job/Build' "$RUNBOOK" \
  && grep -Fq 'Job/Create' "$RUNBOOK" \
  && grep -Fq 'Job/Configure' "$RUNBOOK" \
  && grep -Fq 'Job/Delete' "$RUNBOOK" \
  && grep -Fq 'Overall/Administer' "$RUNBOOK" \
  && grep -Fq 'Script Console' "$RUNBOOK" \
  && grep -Fq 'Jenkins service-account token' "$RUNBOOK" \
  && grep -Fq 'Provider API key' "$RUNBOOK" \
  && grep -Fq 'GitHub App installation/private key' "$RUNBOOK" \
  && grep -Fq 'local-only PAT' "$RUNBOOK" \
  && grep -Fq 'Disposable smoke artifacts' "$RUNBOOK" \
  && grep -Fq 'refresh' "$RUNBOOK" \
  && grep -Fq 'backup' "$RUNBOOK" \
  && grep -Fq '401' "$RUNBOOK" \
  && grep -Fq 'check-credential-hygiene.sh' "$RUNBOOK" \
  && grep -Fq 'write-pilot-fixtures.sh' "$RUNBOOK" \
  && grep -Fq 'ALLOW_LOCAL_PAT=1' "$RUNBOOK" \
  && grep -Fq '0600' "$RUNBOOK"; then
  pass "FR3 runbook has least-privilege permission matrix and full rotation/cleanup checklist"
else
  fail "FR3 runbook permission/rotation checklist"
fi

# ---------------------------------------------------------------------------
# FR4/NFR2: disposable pilot fixture writer
# ---------------------------------------------------------------------------
HTTP_SENTINEL="sentinel-github-token-9f8e7d6c5b4a"
JENKINS_SENTINEL="sentinel-jenkins-token-1a2b3c4d5e6f"

FIX_BAD="$TMP/fixtures-refused"
set +e
GITHUB_AUTH_MODE=pat GITHUB_TOKEN="$HTTP_SENTINEL" JENKINS_TOKEN="$JENKINS_SENTINEL" \
  bash "$FIXTURES" --output-dir "$FIX_BAD" >"$out_file" 2>&1
FIX_CODE=$?
set -e
if [ "$FIX_CODE" -eq 2 ] \
  && grep -Fq -- '--allow-local-pat' "$out_file" \
  && grep -Fq 'ALLOW_LOCAL_PAT=1' "$out_file" \
  && ! grep -Fq "$HTTP_SENTINEL" "$out_file" \
  && ! grep -Fq "$JENKINS_SENTINEL" "$out_file" \
  && [ ! -e "$FIX_BAD/fixtures.json" ] && [ ! -e "$FIX_BAD/state.json" ]; then
  pass "FR4 writer refuses local PAT mode without explicit opt-in and redacts tokens"
else
  fail "FR4 PAT refusal (exit $FIX_CODE, out: $(cat "$out_file"))"
fi

FIX_PAT="$TMP/fixtures-pat"
set +e
GITHUB_AUTH_MODE=pat GITHUB_TOKEN="$HTTP_SENTINEL" JENKINS_TOKEN="$JENKINS_SENTINEL" \
  bash "$FIXTURES" --output-dir "$FIX_PAT" --allow-local-pat \
    --project-id 7 --repo acme/widgets --base-branch main --job widget-ci \
    --ticket-id PILOT-42 --git-sha 0123456789abcdef0123456789abcdef01234567 \
    >"$out_file" 2>&1
FIX_CODE=$?
set -e
if [ "$FIX_CODE" -eq 0 ] \
  && [ "$(stat -c '%a' "$FIX_PAT/fixtures.json")" = "600" ] \
  && [ "$(stat -c '%a' "$FIX_PAT/state.json")" = "600" ] \
  && jq -e '.disposableLocalPilot == true and .projectId == 7 and .repo == "acme/widgets"
      and .baseBranch == "main" and .job == "widget-ci" and .ticketId == "PILOT-42"
      and .githubAuthMode == "pat" and .credentials.githubToken == "[REDACTED]"
      and .credentials.jenkinsToken == "[REDACTED]"' "$FIX_PAT/fixtures.json" >/dev/null \
  && jq -e '.projectId == 7 and .lastSha == "0123456789abcdef0123456789abcdef01234567"
      and .githubAuthMode == "pat"' "$FIX_PAT/state.json" >/dev/null \
  && ! grep -Fq "$HTTP_SENTINEL" "$out_file" \
  && ! grep -Fq "$JENKINS_SENTINEL" "$out_file" \
  && ! grep -RFq "$HTTP_SENTINEL" "$FIX_PAT" \
  && ! grep -RFq "$JENKINS_SENTINEL" "$FIX_PAT"; then
  pass "FR4 --allow-local-pat writes mode-0600 valid fixture/state JSON with redacted tokens"
else
  fail "FR4 opt-in fixture write (exit $FIX_CODE, out: $(cat "$out_file"))"
fi

FIX_ENV_PAT="$TMP/fixtures-env-pat"
set +e
ALLOW_LOCAL_PAT=1 GITHUB_AUTH_MODE=pat \
  bash "$FIXTURES" --output-dir "$FIX_ENV_PAT" >"$out_file" 2>&1
FIX_CODE=$?
set -e
if [ "$FIX_CODE" -eq 0 ] && [ -f "$FIX_ENV_PAT/fixtures.json" ] \
  && [ "$(stat -c '%a' "$FIX_ENV_PAT/fixtures.json")" = "600" ] \
  && jq -e '.githubAuthMode == "pat"' "$FIX_ENV_PAT/fixtures.json" >/dev/null; then
  pass "FR4 ALLOW_LOCAL_PAT=1 permits explicit local PAT fixture output"
else
  fail "FR4 ALLOW_LOCAL_PAT (exit $FIX_CODE, out: $(cat "$out_file"))"
fi

FIX_APP="$TMP/fixtures-app"
set +e
GITHUB_AUTH_MODE=app GITHUB_TOKEN="$HTTP_SENTINEL" JENKINS_TOKEN="$JENKINS_SENTINEL" \
  bash "$FIXTURES" --output-dir "$FIX_APP" >"$out_file" 2>&1
FIX_CODE=$?
set -e
if [ "$FIX_CODE" -eq 0 ] \
  && [ "$(stat -c '%a' "$FIX_APP/fixtures.json")" = "600" ] \
  && [ "$(stat -c '%a' "$FIX_APP/state.json")" = "600" ] \
  && jq -e '.githubAuthMode == "app" and .projectId == 1
      and .credentials.githubToken == "[REDACTED]"
      and .credentials.jenkinsToken == "[REDACTED]"' "$FIX_APP/fixtures.json" >/dev/null \
  && ! grep -Fq "$HTTP_SENTINEL" "$out_file" \
  && ! grep -Fq "$JENKINS_SENTINEL" "$out_file"; then
  pass "FR4 default App mode succeeds without opt-in, writes 0600 files and redacts token fields"
else
  fail "FR4 app fixture write (exit $FIX_CODE, out: $(cat "$out_file"))"
fi

if [ "$FAIL" -gt 0 ]; then
  printf '%s test(s) failed, %s passed\n' "$FAIL" "$PASS" >&2
  exit 1
fi
printf '%s test(s) passed\n' "$PASS"
