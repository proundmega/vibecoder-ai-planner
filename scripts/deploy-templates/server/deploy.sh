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
