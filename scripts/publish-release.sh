#!/usr/bin/env bash
# Build, tag and push the deployable images to the Gitea container registry,
# then generate a small deployment package ZIP with digest-pinned Compose files.
#
# Docker must already be authenticated to the registry, for example:
#   printf '%s' "$TOKEN" | docker login 192.168.3.51:3300 -u gitadmin --password-stdin
#
# Usage:
#   scripts/publish-release.sh --registry 192.168.3.51:3300 \
#     [--namespace gitadmin] [--tag TAG] [--output-dir dist/release]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REGISTRY="${REGISTRY_URL:-}"
NAMESPACE="${REGISTRY_NAMESPACE:-gitadmin}"
TAG="${RELEASE_TAG:-}"
OUTPUT_DIR="${RELEASE_OUTPUT_DIR:-$ROOT/dist/release}"

usage() {
  cat <<'EOF'
Usage: scripts/publish-release.sh --registry HOST:PORT [options]

Builds and pushes:
  vibecode-backend, vibecode-frontend, vibecode-agent,
  vibecode-agent-sandbox, vibecode-sandbox-proxy
and writes:
  <output-dir>/vibecode-release-<tag>.env   digest-pinned image references
  <output-dir>/vibecode-deploy-<tag>.zip    server + agent deployment package

Options:
  --registry HOST:PORT     Gitea container registry (or REGISTRY_URL)
  --namespace OWNER        Gitea owner/namespace (default: gitadmin or REGISTRY_NAMESPACE)
  --tag TAG                Release tag (default: 12-char git SHA or RELEASE_TAG)
  --output-dir DIR         Output directory (default: dist/release)
  -h, --help               Show this help

Environment:
  VIBECODE_CI, VIBECODE_CI_JOB, VIBECODE_CI_BUILD  optional image labels
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --registry)
      [ "$#" -ge 2 ] || { echo "error: --registry requires a value" >&2; exit 2; }
      REGISTRY="$2"; shift 2 ;;
    --namespace)
      [ "$#" -ge 2 ] || { echo "error: --namespace requires a value" >&2; exit 2; }
      NAMESPACE="$2"; shift 2 ;;
    --tag)
      [ "$#" -ge 2 ] || { echo "error: --tag requires a value" >&2; exit 2; }
      TAG="$2"; shift 2 ;;
    --output-dir)
      [ "$#" -ge 2 ] || { echo "error: --output-dir requires a value" >&2; exit 2; }
      OUTPUT_DIR="$2"; shift 2 ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      echo "error: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ -z "$REGISTRY" ]; then
  echo "error: --registry or REGISTRY_URL is required" >&2
  exit 2
fi
REGISTRY="${REGISTRY#http://}"
REGISTRY="${REGISTRY#https://}"
REGISTRY="${REGISTRY%/}"
if ! [[ "$REGISTRY" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]+)?$ ]]; then
  echo "error: registry must be HOST or HOST:PORT (got '$REGISTRY')" >&2
  exit 2
fi
if ! [[ "$NAMESPACE" =~ ^[a-z0-9]+([._-][a-z0-9]+)*$ ]]; then
  echo "error: namespace must be a lowercase Gitea owner name (got '$NAMESPACE')" >&2
  exit 2
fi
if [ -z "$TAG" ]; then
  TAG="$(git -C "$ROOT" rev-parse --short=12 HEAD)"
fi
if ! [[ "$TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
  echo "error: invalid release tag '$TAG'" >&2
  exit 2
fi

for tool in docker node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "error: $tool is required" >&2
    exit 1
  fi
done

cd "$ROOT"
umask 022

bash "$ROOT/agent/scripts/sandbox-image-security.sh" --check-pins

build_and_push() {
  local name="$1"
  local dockerfile="$2"
  local context="$3"
  local repo="$REGISTRY/$NAMESPACE/$name"
  local image="$repo:$TAG"
  local push_output digest ref

  echo "Building $image (dockerfile $dockerfile)" >&2
  docker build \
    --label "com.vibecode.ci=${VIBECODE_CI:-false}" \
    --label "com.vibecode.ci.job=${VIBECODE_CI_JOB:-}" \
    --label "com.vibecode.ci.build=${VIBECODE_CI_BUILD:-}" \
    -f "$ROOT/$dockerfile" \
    -t "$image" \
    "$ROOT/$context" >&2

  echo "Pushing $image" >&2
  if ! push_output="$(docker push "$image" 2>&1)"; then
    printf '%s\n' "$push_output" >&2
    echo "error: failed to push $image" >&2
    return 1
  fi
  printf '%s\n' "$push_output" >&2

  digest="$(printf '%s\n' "$push_output" \
    | sed -n 's/.*digest: \(sha256:[0-9a-fA-F]\{64\}\).*/\1/p' \
    | tail -1 | tr 'A-F' 'a-f')"
  if [ -z "$digest" ]; then
    digest="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" 2>/dev/null \
      | sed -n "s#^${repo}@\\(sha256:[0-9a-fA-F]\\{64\\}\\)\$#\\1#p" \
      | tail -1 | tr 'A-F' 'a-f')"
  fi
  if ! [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "error: could not resolve pushed digest for $image" >&2
    return 1
  fi
  ref="$repo@$digest"
  printf '%s\n' "$ref"
}

backend_ref="$(build_and_push vibecode-backend backend/Dockerfile backend)"
frontend_ref="$(build_and_push vibecode-frontend frontend/Dockerfile frontend)"
agent_ref="$(build_and_push vibecode-agent agent/Dockerfile agent)"
sandbox_ref="$(build_and_push vibecode-agent-sandbox agent/sandbox.Dockerfile agent)"
proxy_ref="$(build_and_push vibecode-sandbox-proxy agent/sandbox-proxy.Dockerfile agent)"

mkdir -p "$OUTPUT_DIR"
release_env_out="$OUTPUT_DIR/vibecode-release-$TAG.env"
package_out="$OUTPUT_DIR/vibecode-deploy-$TAG.zip"

cat > "$release_env_out" <<EOF
# Generated by scripts/publish-release.sh — image references only (no secrets)
RELEASE_TAG=$TAG
REGISTRY_URL=$REGISTRY
VIBECODE_BACKEND_IMAGE=$backend_ref
VIBECODE_FRONTEND_IMAGE=$frontend_ref
AGENT_IMAGE=$agent_ref
SANDBOX_IMAGE=$sandbox_ref
SANDBOX_PROXY_IMAGE=$proxy_ref
POOL_AGENT_IMAGE=$agent_ref
EOF
chmod 644 "$release_env_out"

node "$ROOT/scripts/build-deploy-package.js" \
  --release-env "$release_env_out" \
  --out "$package_out" >/dev/null

echo "Release images:"
echo "  backend:        $backend_ref"
echo "  frontend:       $frontend_ref"
echo "  agent:          $agent_ref"
echo "  sandbox:        $sandbox_ref"
echo "  sandbox proxy:  $proxy_ref"
echo "Release env:      $release_env_out"
echo "Deployment ZIP:   $package_out"
