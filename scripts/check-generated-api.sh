#!/usr/bin/env bash
# Verify the tracked OpenAPI artifacts match a fresh generation.
#
# The env overrides exist for the jest test fixture in
# backend/src/__tests__/generatedApiArtifacts.test.js and local experiments;
# the defaults are what CI and verify-local use.
set -euo pipefail

ROOT="${CHECK_GENERATED_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
SPEC_CMD="${CHECK_GENERATED_SPEC_CMD:-npm run generate:spec}"
API_CMD="${CHECK_GENERATED_API_CMD:-npm run generate:api}"
PATHS="${CHECK_GENERATED_PATHS:-backend/src/api/openapi-generated.json frontend/src/api/generated}"

if [ -z "${PATHS// /}" ]; then
  echo "error: CHECK_GENERATED_PATHS is empty" >&2
  exit 2
fi

cd "$ROOT"
(cd backend && bash -c "$SPEC_CMD" >/dev/null)
(cd frontend && bash -c "$API_CMD" >/dev/null)

# status catches modified tracked files and newly generated untracked models;
# git diff alone would miss a new model file.
status="$(git status --porcelain -uall -- $PATHS)"
if [ -n "$status" ]; then
  echo "error: generated API artifacts are stale; regenerate and commit them." >&2
  echo "$status" >&2
  git diff --stat -- $PATHS >&2 || true
  exit 1
fi
echo "Generated API artifacts are up to date."
