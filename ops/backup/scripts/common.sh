#!/usr/bin/env bash
set -euo pipefail

BACKUP_ROOT="${BACKUP_ROOT:-/backups}"
BACKUP_LOG_FILE="${BACKUP_LOG_FILE:-${BACKUP_ROOT}/logs/backup.log}"
BACKUP_LOG_MAX_BYTES="${BACKUP_LOG_MAX_BYTES:-5242880}"

rotate_log_if_needed() {
  local log_file="$1"
  local max_bytes="$2"
  local log_dir
  log_dir="$(dirname "$log_file")"
  mkdir -p "$log_dir"
  if [[ -f "$log_file" ]]; then
    local size
    size="$(wc -c < "$log_file" 2>/dev/null || echo 0)"
    if (( size >= max_bytes )); then
      [[ -f "${log_file}.2" ]] && mv -f "${log_file}.2" "${log_file}.3"
      [[ -f "${log_file}.1" ]] && mv -f "${log_file}.1" "${log_file}.2"
      mv -f "$log_file" "${log_file}.1"
    fi
  fi
}

log_msg() {
  local level="$1"
  shift
  local msg="$*"
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  local line="[${ts}] [${level}] ${msg}"
  printf '%s\n' "$line" >&2
  rotate_log_if_needed "$BACKUP_LOG_FILE" "$BACKUP_LOG_MAX_BYTES" || true
  printf '%s\n' "$line" >> "$BACKUP_LOG_FILE" 2>/dev/null || true
}

log_info() { log_msg "INFO" "$@"; }
log_warn() { log_msg "WARN" "$@"; }
log_error() { log_msg "ERROR" "$@"; }

resolve_encryption_key() {
  local key=""
  local key_file="${BACKUP_ENCRYPTION_KEY_FILE:-}"
  if [[ -n "$key_file" && -f "$key_file" ]]; then
    key="$(tr -d '\r\n' < "$key_file")"
  elif [[ -n "${BACKUP_ENCRYPTION_KEY:-}" ]]; then
    key="$(printf '%s' "$BACKUP_ENCRYPTION_KEY" | tr -d '\r\n')"
  fi

  local require_enc="${BACKUP_REQUIRE_ENCRYPTION:-false}"
  if [[ "${require_enc,,}" == "true" && -z "$key" ]]; then
    log_error "BACKUP_REQUIRE_ENCRYPTION=true nhưng chưa cấu hình BACKUP_ENCRYPTION_KEY hoặc BACKUP_ENCRYPTION_KEY_FILE."
    return 1
  fi
  printf '%s' "$key"
}

extract_mongo_db_name() {
  local uri="$1"
  local without_query="${uri%%\?*}"
  local without_scheme="${without_query#*://}"
  local path_part="${without_scheme#*/}"
  if [[ "$path_part" == "$without_scheme" || -z "$path_part" ]]; then
    printf 'image_annotation'
  else
    printf '%s' "${path_part%%/*}"
  fi
}

MC_CONFIG_DIR=""
mc_cmd() {
  mc --config-dir "$MC_CONFIG_DIR" "$@"
}

configure_mc_alias() {
  local endpoint="${MINIO_ENDPOINT:-minio}"
  local port="${MINIO_PORT:-9000}"
  local access_key="${MINIO_ACCESS_KEY:-}"
  local secret_key="${MINIO_SECRET_KEY:-}"
  local use_ssl="${MINIO_USE_SSL:-${MINIO_SECURE:-false}}"

  if [[ -z "$access_key" || -z "$secret_key" ]]; then
    log_error "Thiếu MINIO_ACCESS_KEY hoặc MINIO_SECRET_KEY."
    return 1
  fi

  local scheme="http"
  if [[ "$endpoint" == https://* ]] || [[ "${use_ssl,,}" == "true" ]]; then
    scheme="https"
  fi
  endpoint="${endpoint#http://}"
  endpoint="${endpoint#https://}"
  endpoint="${endpoint%%/*}"

  local host_port="$endpoint"
  if [[ "$endpoint" != *:* ]]; then
    host_port="${endpoint}:${port}"
  fi

  MC_CONFIG_DIR="$(mktemp -d)"
  chmod 700 "$MC_CONFIG_DIR"
  mc_cmd alias set labelweb "${scheme}://${host_port}" "$access_key" "$secret_key" --api S3v4 >/dev/null
}
