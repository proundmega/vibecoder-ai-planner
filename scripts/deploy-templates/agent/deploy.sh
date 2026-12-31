#!/usr/bin/env bash
# Pull the digest-pinned agent images and start the supervisor.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "error: agent/.env not found; copy .env.example to .env and edit it first" >&2
  exit 1
fi
if [ ! -f agent.ini ]; then
  echo "error: agent/agent.ini not found; copy agent.ini.example to agent.ini and edit it first" >&2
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

if [ ! -d repos ]; then
  mkdir -p repos
fi
if [ "$(stat -c %u repos 2>/dev/null || echo 0)" != "100" ]; then
  echo "warning: agent/repos should be owned by uid 100, gid 101: sudo chown 100:101 repos" >&2
fi

compose() {
  docker compose --env-file .env -f docker-compose.yml "$@"
}

echo "WARNING: this remote agent package is HOST-MODE-ONLY (SANDBOX_MODE=host);" >&2
echo "WARNING: repo commands run on the supervisor filesystem (no security boundary)." >&2
echo "WARNING: use trusted repositories only; Docker sandbox mode is not packaged." >&2

echo "Pulling agent image..."
compose pull

echo "Starting agent supervisor..."
compose up -d --no-build
compose ps
echo "Agent supervisor started. Follow logs with: docker compose --env-file .env -f docker-compose.yml logs -f supervisor"
