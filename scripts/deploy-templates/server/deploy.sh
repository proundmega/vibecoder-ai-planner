#!/usr/bin/env bash
# Pull the digest-pinned server images and start the production stack.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "error: server/.env not found; copy .env.example to .env and edit it first" >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker is required" >&2
  exit 1
fi

# Warn when .env is behind the shipped template; never rewrite operator config here.
if [ -x ./env-migrate.sh ] && [ -f .env.example ]; then
  env_check_output=""
  env_check_status=0
  env_check_output="$(./env-migrate.sh --template .env.example --target .env --check 2>&1)" || env_check_status=$?
  if [ "$env_check_status" -eq 1 ]; then
    echo "warning: .env is missing new keys from .env.example (deploy continues; migrate when ready):" >&2
    printf '%s\n' "$env_check_output" >&2
    echo "  ./env-migrate.sh --template .env.example --target .env --diff" >&2
    echo "  ./env-migrate.sh --template .env.example --target .env --write" >&2
  elif [ "$env_check_status" -ne 0 ]; then
    echo "error: env migration check failed; fix .env before deploying" >&2
    printf '%s\n' "$env_check_output" >&2
    exit 1
  fi
fi

compose() {
  docker compose --env-file .env -f docker-compose.yml "$@"
}

echo "Pulling server images..."
compose pull

echo "Starting server stack..."
compose up -d --no-build

echo "Waiting for API and frontend health checks..."
ready=0
for _ in $(seq 1 60); do
  api_id="$(compose ps -q api 2>/dev/null | head -1 || true)"
  frontend_id="$(compose ps -q frontend 2>/dev/null | head -1 || true)"
  api_state=""
  frontend_state=""
  if [ -n "$api_id" ]; then
    api_state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$api_id" 2>/dev/null || true)"
  fi
  if [ -n "$frontend_id" ]; then
    frontend_state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$frontend_id" 2>/dev/null || true)"
  fi
  if [ "$api_state" = "healthy" ] && [ "$frontend_state" = "healthy" ]; then
    ready=1
    break
  fi
  sleep 3
done

compose ps
if [ "$ready" -ne 1 ]; then
  echo "error: server services did not become healthy in time" >&2
  compose logs --tail=80 api frontend migrate || true
  exit 1
fi
echo "Server stack is ready."
