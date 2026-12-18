#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
source "${SCRIPT_DIR}/common.sh"

if [[ $# -gt 0 && "$1" != "--daemon" ]]; then
  exec "$@"
fi

CRON_EXPR="${BACKUP_CRON:-0 2 * * *}"
if [[ ! "$CRON_EXPR" =~ ^([0-9*/,-]+[[:space:]]+){4}[0-9*/,-]+$ ]]; then
  log_error "BACKUP_CRON không hợp lệ: ${CRON_EXPR}"
  exit 1
fi

ENV_FILE="/run/labelweb-backup.env"
{
  for var in \
    TZ BACKUP_ROOT BACKUP_LOG_FILE BACKUP_METRICS_DIR BACKUP_RETENTION_DAYS \
    BACKUP_RETENTION_MIN_KEEP BACKUP_ENCRYPTION_KEY BACKUP_ENCRYPTION_KEY_FILE \
    BACKUP_REQUIRE_ENCRYPTION MONGO_URI MINIO_ENDPOINT MINIO_PORT \
    MINIO_ACCESS_KEY MINIO_SECRET_KEY MINIO_USE_SSL MINIO_SECURE \
    MINIO_BUCKET_NAME FINAL_MASK_BUCKET AI_MODEL_BUCKET; do
    if [[ -n "${!var:-}" ]]; then
      printf 'export %s=%q\n' "$var" "${!var}"
    fi
  done
} > "$ENV_FILE"
chmod 600 "$ENV_FILE"

cat > /etc/cron.d/labelweb-backup <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
${CRON_EXPR} root . ${ENV_FILE} && /scripts/backup.sh >> /proc/1/fd/1 2>> /proc/1/fd/2
EOF
chmod 644 /etc/cron.d/labelweb-backup

log_info "Khởi động backup scheduler với lịch BACKUP_CRON='${CRON_EXPR}', retention=${BACKUP_RETENTION_DAYS:-14} ngày (giữ tối thiểu ${BACKUP_RETENTION_MIN_KEEP:-7} bản)."

if [[ "${BACKUP_RUN_ON_START:-false}" == "true" ]]; then
  log_info "BACKUP_RUN_ON_START=true: chạy backup ngay khi khởi động."
  /scripts/backup.sh
fi

exec cron -f
