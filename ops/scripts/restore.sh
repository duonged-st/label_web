#!/usr/bin/env bash
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"

if [[ "${1:-}" == "-f" && -n "${2:-}" ]]; then
  COMPOSE_FILE="$2"
  shift 2
fi

exec docker compose -f "$COMPOSE_FILE" -f "$(dirname "$COMPOSE_FILE")/docker-compose.ops.yml" --profile backup run --rm -T backup /scripts/restore.sh "$@"
