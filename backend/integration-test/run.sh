#!/usr/bin/env bash
# Full integration test suite — runs against real Docker containers + real PostgreSQL.
# Usage: ./run.sh          (brings up docker compose first)
#        ./run.sh --only   (skips docker compose up, assumes services already running)
#        ./run.sh --verbose (verbose debug output)
#        ./run.sh --jest-shard i/n  (runs only the Jest suite shard i of n)
#        ./run.sh --curl-only       (runs only the post-Jest curl suites)
#        ./run.sh --list   (prints suite names without running)
#
# Test suites are split into individual files under suites/ for easy editing:
#   health.test.sh          — Health & version checks
#   auth.test.sh            — Registration, login, token validation
#   projects.test.sh        — Project CRUD
#   tickets.test.sh         — Ticket CRUD
#   status_transitions.test.sh  — Valid/invalid status transitions
#   frontend.test.sh        — Frontend SPA serving
#   frontend_proxy.test.sh  — API proxy via frontend
#   route_ordering.test.sh  — Route precedence (tickets vs project)
#   user_role_access.test.sh    — User role ticket access
#   user_management.test.sh     — Role-based user management
#   ticket_permissions.test.sh  — Role-based ticket permissions
#   approvals.test.sh         — Approval workflow
#   jwt_expiry.test.sh        — JWT token expiry validation
#   frontend_crud.test.sh     — Ticket CRUD via /api/tickets
#   credentials.test.sh       — Secure API key management
#   usage_tracking.test.sh    — Usage logging & model pricing
#   billing.test.sh           — Billing aggregation
#   agent_memory.test.sh      — Shared agent memory (pgvector)
#   rate_limiter.test.sh      — Rate limit enforcement
#   file_upload.test.sh       — Attachment upload
#   permission_matrix.test.sh — Role × endpoint matrix
#   metrics.test.sh           — Prometheus metrics endpoints
# set -o pipefail: catches pipe failures in output (e.g., grep returning 1 when no match)
# without set -e, so suites can handle failures explicitly via pass()/fail()
set -o pipefail

# ── List flag (before dependency check so it works regardless) ────────────────
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SUITES_DIR="$ROOT/integration-test/suites"
if [[ "${1:-}" == "--list" ]]; then
  echo "Available test suites:"
  for suite_file in "$SUITES_DIR"/*.test.sh; do
    basename "$suite_file" .test.sh
  done
  exit 0
fi

# ── Check dependencies ────────────────────────────────────────────────────────
command -v jq >/dev/null 2>&1 || { echo "ERROR: jq is required. Install with: apt-get install jq"; exit 1; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${BASE_URL:-http://localhost:3001}"
RETRIES=30
RETRY_INTERVAL=2

# ── Source helpers ────────────────────────────────────────────────────────────
source "$ROOT/integration-test/helpers.sh"

# ── Main ──────────────────────────────────────────────────────────────────────

run_jest() {
  local shard="${1:-}"
  local output
  local jest_exit
  local -a jest_args=(--config jest.integration.config.js --verbose)
  if [ -n "$shard" ]; then
    jest_args+=("--shard=$shard")
  fi

  echo ""
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "  Jest Integration Tests (PostgreSQL)"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  cd "$ROOT"
  output=$(npx jest "${jest_args[@]}" 2>&1)
  jest_exit=$?
  echo "$output" | tail -20
  if [ "$jest_exit" -ne 0 ]; then
    # forceExit can return 1 after a passing run when a handle is still open.
    if echo "$output" | grep -E "^Tests:.*passed" >/dev/null 2>&1 \
      && ! echo "$output" | grep -E "^(Test Suites:|Tests:).*failed" >/dev/null 2>&1; then
      echo "Jest exited $jest_exit but reported no failures; continuing."
    else
      echo ""
      echo "FAILED: Jest integration tests exited with code $jest_exit"
      return "$jest_exit"
    fi
  fi
  return 0
}

run_curl_suite() {
  local verbose="${1:-false}"

  # The Jest integration bootstrap may drop and recreate the schema when the
  # fg-54 clean-cut migration is present. Seed the admin only after Jest so
  # the curl suites use a token for a live user (ip_whitelist.created_by FK).
  # Keep ADMIN_TOKEN global: the sourced suites read it.
  ADMIN_TOKEN=$(seed_user "admin@vibecode.dev" "password123" "super_admin" "Admin")
  if [ -z "$ADMIN_TOKEN" ]; then
    echo "FATAL: Failed to seed admin user after Jest. API may be unreachable."
    return 1
  fi
  echo "Admin token seeded after Jest: ${ADMIN_TOKEN:0:10}..."
  if $verbose; then
    echo "DEBUG: Checking if admin user exists in DB..."
    if docker_exec vibecode-postgres psql -U postgres -d vibecode -t -c "SELECT id FROM users WHERE email='admin@vibecode.dev';" >/dev/null 2>&1; then
      echo "DEBUG: Admin user EXISTS in database"
    else
      echo "DEBUG: Admin user NOT FOUND in database"
    fi
  fi

  echo ""
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "  Integration Test Suite (curl + Docker)"
  echo "  $(date '+%Y-%m-%d %H:%M:%S')"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

  # Source and run each test suite (suites have inline code, not function-wrapped)
  for suite_file in "$SUITES_DIR"/*.test.sh; do
    base=$(basename "$suite_file" .test.sh)
    echo ""
    echo "--- Running: $base ---"
    source "$suite_file"
  done

  echo ""
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "  Results: $PASS passed, $FAIL failed, $((PASS + FAIL)) total"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

  for t in "${TESTS[@]}"; do
    echo "  $t"
  done

  if [ "$FAIL" -gt 0 ]; then
    echo ""
    echo "FAILED: $FAIL test(s) failed"
    return 1
  fi

  echo ""
  echo "ALL TESTS PASSED"
  return 0
}

main() {
  # Set INTEGRATION_TESTS=1 BEFORE any docker compose commands to disable rate limiting
  export INTEGRATION_TESTS=1

  local mode="full"
  local skip_start=false
  local verbose=false
  local shard=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --only)
        skip_start=true
        ;;
      --verbose)
        verbose=true
        ;;
      --jest-shard)
        if [[ $# -lt 2 ]]; then
          echo "ERROR: --jest-shard expects i/n (i <= n)" >&2
          exit 2
        fi
        shard="$2"
        if [[ ! "$shard" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] \
          || (( 10#${BASH_REMATCH[1]} > 10#${BASH_REMATCH[2]} )); then
          echo "ERROR: --jest-shard expects i/n (i <= n)" >&2
          exit 2
        fi
        mode="jest-shard"
        skip_start=true
        shift
        ;;
      --curl-only)
        mode="curl-only"
        skip_start=true
        ;;
      *)
        echo "ERROR: unknown argument: $1" >&2
        exit 2
        ;;
    esac
    shift
  done

  # Test-only hook: let the shell regression test verify parsing without a stack.
  if [[ "${RUN_SH_TEST:-0}" == "1" ]]; then
    echo "MODE=$mode SKIP_START=$skip_start VERBOSE=$verbose SHARD=$shard"
    exit 0
  fi

  if [[ "$mode" == "jest-shard" ]]; then
    echo "Integration shard $shard (db=${DATABASE_URL##*/})"
    run_jest "$shard"
    exit $?
  fi

  if [[ "$mode" == "full" ]]; then
    # Helper unit tests first: they need no stack, and a helper regression should
    # fail fast before Compose startup and the database cleanup below.
    if ! bash "$ROOT/integration-test/helpers_unit.test.sh"; then
      echo "FAILED: helper unit tests"
      exit 1
    fi

    if ! $skip_start; then
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo "  Starting Docker Compose"
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      docker_compose down --remove-orphans 2>/dev/null || true
      docker_compose build api 2>&1 | tail -3
      docker_compose up -d 2>&1 | tail -5
      docker_compose up -d --force-recreate api 2>&1 | tail -3
      sleep 8
    fi
  fi

  wait_for_api
  clean_db
  wait_for_api

  if [[ "$mode" == "full" ]]; then
    run_jest ""
    exit $?
  fi

  # MODE=curl-only: the Jest bootstrap/schema reset already happened.
  run_curl_suite "$verbose"
  exit $?
}

main "$@"
