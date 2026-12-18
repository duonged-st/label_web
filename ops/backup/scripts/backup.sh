#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
source "${SCRIPT_DIR}/common.sh"

START_TS="$(date +%s)"
BACKUP_COMPLETED="false"
STAGE_DIR=""
PASS_FILE=""

cleanup() {
  local exit_code=$?
  if [[ -n "$PASS_FILE" && -f "$PASS_FILE" ]]; then
    rm -f "$PASS_FILE"
  fi
  if [[ -n "$MC_CONFIG_DIR" && -d "$MC_CONFIG_DIR" ]]; then
    rm -rf "$MC_CONFIG_DIR"
  fi
  if [[ "$BACKUP_COMPLETED" != "true" ]]; then
    if [[ -n "$STAGE_DIR" && -d "$STAGE_DIR" ]]; then
      rm -rf "$STAGE_DIR"
    fi
    local end_ts duration
    end_ts="$(date +%s)"
    duration=$(( end_ts - START_TS ))
    write_backup_metrics 0 "$duration" 0 || true
    log_error "Backup thất bại sau ${duration}s (exit=${exit_code})."
  fi
}
trap cleanup EXIT

if [[ -z "${MONGO_URI:-}" ]]; then
  log_error "Thiếu MONGO_URI."
  exit 1
fi

ENC_KEY="$(resolve_encryption_key)"
configure_mc_alias

BACKUP_ID="$(date -u +%Y%m%dT%H%M%SZ)"
if [[ -e "${BACKUP_ROOT}/snapshots/${BACKUP_ID}" ]]; then
  BACKUP_ID="${BACKUP_ID}-$$"
fi

STAGE_DIR="${BACKUP_ROOT}/.staging/${BACKUP_ID}"
mkdir -p "${STAGE_DIR}/minio" "${BACKUP_ROOT}/snapshots"

log_info "Bắt đầu backup snapshot=${BACKUP_ID} (MongoDB trước, MinIO sau)."

# 1. Dump MongoDB first so annotations/metadata never reference future MinIO objects
MONGO_ARCHIVE="${STAGE_DIR}/mongodb.archive.gz"
mongodump --uri="$MONGO_URI" --archive="$MONGO_ARCHIVE" --gzip --quiet

MONGO_DB_NAME="$(extract_mongo_db_name "$MONGO_URI")"
MONGO_COLLECTIONS_JSON="$(mongosh --quiet "$MONGO_URI" --eval '
  JSON.stringify(
    db.getCollectionNames().sort().reduce(function(acc, name) {
      acc[name] = db.getCollection(name).countDocuments({});
      return acc;
    }, {})
  )
' 2>/dev/null | tail -n 1 || echo '{}')"
if ! printf '%s' "$MONGO_COLLECTIONS_JSON" | jq -e . >/dev/null 2>&1; then
  MONGO_COLLECTIONS_JSON='{}'
fi

# 2. Mirror MinIO buckets (originals, final-masks, aimodels, plus any discovered buckets)
declare -A SEEN_BUCKETS=()
BUCKETS=()
add_bucket() {
  local b="$1"
  [[ -z "$b" ]] && return
  if [[ -z "${SEEN_BUCKETS[$b]:-}" ]]; then
    SEEN_BUCKETS["$b"]=1
    BUCKETS+=("$b")
  fi
}

add_bucket "${MINIO_BUCKET_NAME:-originals}"
add_bucket "${FINAL_MASK_BUCKET:-final-masks}"
add_bucket "${AI_MODEL_BUCKET:-aimodels}"

while IFS= read -r discovered; do
  add_bucket "$discovered"
done < <(mc_cmd ls --json labelweb 2>/dev/null | jq -r 'select(.type == "folder") | .key | rtrimstr("/")' || true)

MINIO_MANIFEST_JSON='{}'
for bucket in "${BUCKETS[@]}"; do
  if mc_cmd ls "labelweb/${bucket}" >/dev/null 2>&1; then
    target_dir="${STAGE_DIR}/minio/${bucket}"
    mkdir -p "$target_dir"
    mc_cmd mirror --quiet "labelweb/${bucket}" "$target_dir"
    obj_count="$(find "$target_dir" -type f | wc -l | tr -d ' ')"
    total_bytes="$(find "$target_dir" -type f -exec stat -c %s {} + 2>/dev/null | awk '{s+=$1} END{print s+0}')"
    MINIO_MANIFEST_JSON="$(printf '%s' "$MINIO_MANIFEST_JSON" | jq -c \
      --arg b "$bucket" \
      --argjson count "${obj_count:-0}" \
      --argjson bytes "${total_bytes:-0}" \
      '. + {($b): {exists: true, objects: $count, bytes: $bytes}}')"
    log_info "Đã mirror bucket '${bucket}': ${obj_count} object (${total_bytes} bytes)."
  else
    MINIO_MANIFEST_JSON="$(printf '%s' "$MINIO_MANIFEST_JSON" | jq -c \
      --arg b "$bucket" \
      '. + {($b): {exists: false, objects: 0, bytes: 0}}')"
    log_info "Bucket '${bucket}' chưa tồn tại trên MinIO, bỏ qua."
  fi
done

CREATED_AT_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
jq -n \
  --argjson schemaVersion 1 \
  --arg backupId "$BACKUP_ID" \
  --arg createdAtUtc "$CREATED_AT_UTC" \
  --arg mongoDatabase "$MONGO_DB_NAME" \
  --arg consistencyOrder "mongodb-then-minio" \
  --argjson mongoCollections "$MONGO_COLLECTIONS_JSON" \
  --argjson minioBuckets "$MINIO_MANIFEST_JSON" \
  '{
    schemaVersion: $schemaVersion,
    backupId: $backupId,
    createdAtUtc: $createdAtUtc,
    consistencyOrder: $consistencyOrder,
    mongoDatabase: $mongoDatabase,
    mongoCollections: $mongoCollections,
    minioBuckets: $minioBuckets
  }' > "${STAGE_DIR}/manifest.json"

# 3. Package & compress
ARCHIVE_BASE="labelweb-backup-${BACKUP_ID}.tar.gz"
tar -czf "${STAGE_DIR}/${ARCHIVE_BASE}" -C "$STAGE_DIR" manifest.json mongodb.archive.gz minio
rm -rf "${STAGE_DIR}/mongodb.archive.gz" "${STAGE_DIR}/minio" "${STAGE_DIR}/manifest.json"

FINAL_ARCHIVE="$ARCHIVE_BASE"
ENCRYPTED="false"

# 4. Optional/Required AES-256-CBC PBKDF2 encryption
if [[ -n "$ENC_KEY" ]]; then
  PASS_FILE="$(mktemp)"
  chmod 600 "$PASS_FILE"
  printf '%s' "$ENC_KEY" > "$PASS_FILE"
  FINAL_ARCHIVE="${ARCHIVE_BASE}.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -md sha256 \
    -in "${STAGE_DIR}/${ARCHIVE_BASE}" \
    -out "${STAGE_DIR}/${FINAL_ARCHIVE}" \
    -pass "file:${PASS_FILE}"
  rm -f "${STAGE_DIR}/${ARCHIVE_BASE}" "$PASS_FILE"
  PASS_FILE=""
  ENCRYPTED="true"
fi

# 5. Checksum & unencrypted sidecar metadata
(
  cd "$STAGE_DIR"
  sha256sum "$FINAL_ARCHIVE" > SHA256SUMS
)

ARCHIVE_SIZE="$(stat -c %s "${STAGE_DIR}/${FINAL_ARCHIVE}")"
jq -n \
  --arg backupId "$BACKUP_ID" \
  --arg createdAtUtc "$CREATED_AT_UTC" \
  --arg archiveFile "$FINAL_ARCHIVE" \
  --arg mongoDatabase "$MONGO_DB_NAME" \
  --argjson encrypted "$ENCRYPTED" \
  --argjson sizeBytes "$ARCHIVE_SIZE" \
  --argjson mongoCollections "$MONGO_COLLECTIONS_JSON" \
  --argjson minioBuckets "$MINIO_MANIFEST_JSON" \
  '{
    backupId: $backupId,
    createdAtUtc: $createdAtUtc,
    encrypted: $encrypted,
    archiveFile: $archiveFile,
    sizeBytes: $sizeBytes,
    mongoDatabase: $mongoDatabase,
    mongoCollections: $mongoCollections,
    minioBuckets: $minioBuckets
  }' > "${STAGE_DIR}/metadata.json"

SNAPSHOT_DIR="${BACKUP_ROOT}/snapshots/${BACKUP_ID}"
mv "$STAGE_DIR" "$SNAPSHOT_DIR"
STAGE_DIR=""
cp -f "${SNAPSHOT_DIR}/metadata.json" "${BACKUP_ROOT}/latest.json"

# 6. Retention policy (run only after verified backup succeeds)
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
MIN_KEEP="${BACKUP_RETENTION_MIN_KEEP:-7}"

mapfile -t ALL_SNAPS < <(find "${BACKUP_ROOT}/snapshots" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort -r)
INDEX=0
PRUNED=0
for snap_name in "${ALL_SNAPS[@]}"; do
  INDEX=$(( INDEX + 1 ))
  if (( INDEX <= MIN_KEEP )); then
    continue
  fi
  snap_path="${BACKUP_ROOT}/snapshots/${snap_name}"
  if [[ -n "$(find "$snap_path" -maxdepth 0 -mtime +"$RETENTION_DAYS" -print 2>/dev/null)" ]]; then
    rm -rf "$snap_path"
    PRUNED=$(( PRUNED + 1 ))
    log_info "Đã xóa snapshot quá hạn retention (${RETENTION_DAYS}d): ${snap_name}"
  fi
done

END_TS="$(date +%s)"
DURATION=$(( END_TS - START_TS ))
BACKUP_COMPLETED="true"
write_backup_metrics 1 "$DURATION" "$ARCHIVE_SIZE"
log_info "Backup thành công snapshot=${BACKUP_ID} encrypted=${ENCRYPTED} size=${ARCHIVE_SIZE}B duration=${DURATION}s pruned=${PRUNED}."
