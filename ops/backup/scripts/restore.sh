#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
source "${SCRIPT_DIR}/common.sh"

BACKUP_PATH=""
DRY_RUN="false"
VERIFY_ONLY="false"
CONFIRM_PHRASE=""

usage() {
  cat <<'EOF'
Usage: restore.sh --backup <snapshot-dir-or-archive> [options]

Options:
  --backup <path>              Path to snapshot directory (recommended) or archive file
  --dry-run                    Verify checksum, decrypt/inspect archive, print plan, make NO writes
  --verify-only                Verify checksum and archive integrity only
  --confirm-overwrite <phrase> Non-interactive confirmation (must equal "RESTORE LABELWEB")
  -h, --help                   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup)
      BACKUP_PATH="${2:-}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    --verify-only)
      VERIFY_ONLY="true"
      shift
      ;;
    --confirm-overwrite)
      CONFIRM_PHRASE="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      log_error "Tham số không hợp lệ: $1"
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$BACKUP_PATH" ]]; then
  log_error "Thiếu --backup <path>."
  usage
  exit 1
fi

SNAPSHOT_DIR=""
ARCHIVE_NAME=""
if [[ -d "$BACKUP_PATH" ]]; then
  SNAPSHOT_DIR="$(cd "$BACKUP_PATH" && pwd)"
  if [[ -f "${SNAPSHOT_DIR}/SHA256SUMS" ]]; then
    ARCHIVE_NAME="$(awk '{print $2; exit}' "${SNAPSHOT_DIR}/SHA256SUMS")"
  fi
elif [[ -f "$BACKUP_PATH" ]]; then
  SNAPSHOT_DIR="$(cd "$(dirname "$BACKUP_PATH")" && pwd)"
  ARCHIVE_NAME="$(basename "$BACKUP_PATH")"
else
  log_error "Không tìm thấy đường dẫn backup: ${BACKUP_PATH}"
  exit 1
fi

if [[ -z "$ARCHIVE_NAME" || ! -f "${SNAPSHOT_DIR}/${ARCHIVE_NAME}" ]]; then
  log_error "Không tìm thấy file archive trong ${SNAPSHOT_DIR}."
  exit 1
fi

if [[ ! -f "${SNAPSHOT_DIR}/SHA256SUMS" ]]; then
  log_error "Thiếu file SHA256SUMS trong ${SNAPSHOT_DIR}."
  exit 1
fi

WORK_DIR=""
PASS_FILE=""
cleanup() {
  if [[ -n "$PASS_FILE" && -f "$PASS_FILE" ]]; then
    rm -f "$PASS_FILE"
  fi
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR"
  fi
  if [[ -n "$MC_CONFIG_DIR" && -d "$MC_CONFIG_DIR" ]]; then
    rm -rf "$MC_CONFIG_DIR"
  fi
}
trap cleanup EXIT

log_info "Đang kiểm tra checksum SHA-256 tại ${SNAPSHOT_DIR}..."
(
  cd "$SNAPSHOT_DIR"
  sha256sum -c SHA256SUMS
)

WORK_DIR="$(mktemp -d)"
chmod 700 "$WORK_DIR"
TAR_PATH="${SNAPSHOT_DIR}/${ARCHIVE_NAME}"

if [[ "$ARCHIVE_NAME" == *.enc ]]; then
  ENC_KEY="$(resolve_encryption_key)"
  if [[ -z "$ENC_KEY" ]]; then
    log_error "Backup được mã hóa nhưng thiếu BACKUP_ENCRYPTION_KEY hoặc BACKUP_ENCRYPTION_KEY_FILE."
    exit 1
  fi
  PASS_FILE="$(mktemp)"
  chmod 600 "$PASS_FILE"
  printf '%s' "$ENC_KEY" > "$PASS_FILE"
  TAR_PATH="${WORK_DIR}/decrypted.tar.gz"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 \
    -in "${SNAPSHOT_DIR}/${ARCHIVE_NAME}" \
    -out "$TAR_PATH" \
    -pass "file:${PASS_FILE}"
  rm -f "$PASS_FILE"
  PASS_FILE=""
fi

EXTRACT_DIR="${WORK_DIR}/extracted"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$TAR_PATH" -C "$EXTRACT_DIR"

if [[ ! -f "${EXTRACT_DIR}/manifest.json" || ! -f "${EXTRACT_DIR}/mongodb.archive.gz" || ! -d "${EXTRACT_DIR}/minio" ]]; then
  log_error "Archive backup thiếu manifest.json, mongodb.archive.gz hoặc thư mục minio."
  exit 1
fi

gzip -t "${EXTRACT_DIR}/mongodb.archive.gz"

echo "=== THÔNG TIN SNAPSHOT PHỤC HỒI ==="
jq . "${EXTRACT_DIR}/manifest.json"

if [[ "$VERIFY_ONLY" == "true" ]]; then
  log_info "Verify-only hoàn tất: checksum, giải mã và cấu trúc archive hợp lệ."
  exit 0
fi

if [[ "$DRY_RUN" == "true" ]]; then
  log_info "Dry-run hoàn tất: dữ liệu backup hợp lệ, KHÔNG có thay đổi nào được ghi vào MongoDB hoặc MinIO."
  exit 0
fi

if [[ "$CONFIRM_PHRASE" != "RESTORE LABELWEB" ]]; then
  if [[ -t 0 ]]; then
    echo ""
    echo "CẢNH BÁO: Thao tác này sẽ GHI ĐÈ toàn bộ dữ liệu MongoDB và đồng bộ lại các bucket MinIO từ snapshot."
    read -r -p "Nhập chính xác 'RESTORE LABELWEB' để tiếp tục: " user_input
    if [[ "$user_input" != "RESTORE LABELWEB" ]]; then
      log_warn "Người dùng hủy thao tác restore."
      exit 1
    fi
  else
    log_error "Từ chối restore không tương tác khi thiếu --confirm-overwrite \"RESTORE LABELWEB\"."
    exit 1
  fi
fi

if [[ -z "${MONGO_URI:-}" ]]; then
  log_error "Thiếu MONGO_URI."
  exit 1
fi

configure_mc_alias

# Restore order: MinIO first, MongoDB second (matching LabelWeb consistency invariant)
for bucket_dir in "${EXTRACT_DIR}/minio"/*; do
  [[ -d "$bucket_dir" ]] || continue
  bucket="$(basename "$bucket_dir")"
  mc_cmd mb --ignore-existing "labelweb/${bucket}" >/dev/null
  mc_cmd anonymous set none "labelweb/${bucket}" >/dev/null 2>&1 || true
  mc_cmd mirror --overwrite --remove --quiet "$bucket_dir" "labelweb/${bucket}"
  restored_objs="$(find "$bucket_dir" -type f | wc -l | tr -d ' ')"
  log_info "Đã phục hồi bucket '${bucket}' (${restored_objs} object)."
done

mongorestore --uri="$MONGO_URI" --archive="${EXTRACT_DIR}/mongodb.archive.gz" --gzip --drop --quiet
log_info "Đã phục hồi MongoDB thành công."

POST_COUNTS="$(mongosh --quiet "$MONGO_URI" --eval '
  JSON.stringify(
    db.getCollectionNames().sort().reduce(function(acc, name) {
      acc[name] = db.getCollection(name).countDocuments({});
      return acc;
    }, {})
  )
' 2>/dev/null | tail -n 1 || echo '{}')"
log_info "Số bản ghi MongoDB sau phục hồi: ${POST_COUNTS}"
log_info "Restore hoàn tất. Hãy khởi động lại container backend nếu đang chạy để đối soát trạng thái Final Mask."
