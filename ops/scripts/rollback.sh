#!/usr/bin/env bash
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
DRY_RUN="false"
TARGET_SERVICES=()

usage() {
  cat <<'EOF'
Usage: rollback.sh [options]

Options:
  -f, --compose-file <path>  Compose file (default: docker-compose.prod.yml)
  --tag <tag>                Rollback full stack using IMAGE_TAG=<tag> (e.g. v1.1.0 or sha-8226efb)
  --frontend <tag>           Rollback only frontend (sets FRONTEND_IMAGE_TAG)
  --backend <tag>            Rollback only backend (sets BACKEND_IMAGE_TAG)
  --ai-service <tag>         Rollback only ai-service (sets AI_SERVICE_IMAGE_TAG)
  --dry-run                  Validate and print resolved image references without pulling or restarting
  -h, --help                 Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--compose-file)
      COMPOSE_FILE="${2:-}"
      shift 2
      ;;
    --tag)
      export IMAGE_TAG="${2:-}"
      shift 2
      ;;
    --frontend)
      export FRONTEND_IMAGE_TAG="${2:-}"
      TARGET_SERVICES+=("frontend")
      shift 2
      ;;
    --backend)
      export BACKEND_IMAGE_TAG="${2:-}"
      TARGET_SERVICES+=("backend")
      shift 2
      ;;
    --ai-service)
      export AI_SERVICE_IMAGE_TAG="${2:-}"
      TARGET_SERVICES+=("ai-service")
      shift 2
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "${IMAGE_TAG:-}" && ${#TARGET_SERVICES[@]} -eq 0 ]]; then
  echo "Specify --tag <tag> or at least one of --frontend, --backend, --ai-service." >&2
  usage
  exit 1
fi

if [[ -n "${IMAGE_TAG:-}" ]]; then
  TARGET_SERVICES=("frontend" "backend" "ai-service")
fi

# Deduplicate target services
mapfile -t UNIQUE_SERVICES < <(printf '%s\n' "${TARGET_SERVICES[@]}" | awk '!seen[$0]++')

echo "Validating Compose configuration (${COMPOSE_FILE})..."
docker compose -f "$COMPOSE_FILE" config | grep -E 'image:.*labelweb-' || true

if [[ "$DRY_RUN" == "true" ]]; then
  echo "Dry-run complete. No images were pulled and no containers were restarted."
  exit 0
fi

echo "Pulling target images first: ${UNIQUE_SERVICES[*]}..."
docker compose -f "$COMPOSE_FILE" pull "${UNIQUE_SERVICES[@]}"

echo "Applying rollback for: ${UNIQUE_SERVICES[*]}..."
docker compose -f "$COMPOSE_FILE" up -d --no-deps "${UNIQUE_SERVICES[@]}"

echo "Waiting for health status..."
for _ in $(seq 1 18); do
  unhealthy="$(docker compose -f "$COMPOSE_FILE" ps --format json 2>/dev/null | grep -E '"Health":"(starting|unhealthy)"' || true)"
  if [[ -z "$unhealthy" ]]; then
    break
  fi
  sleep 5
done

docker compose -f "$COMPOSE_FILE" ps
