# Hướng dẫn Backup & Restore LabelWeb

Hệ thống backup được thiết kế bằng các công cụ chuẩn (`mongodump` / `mongorestore` từ `mongo:8` và MinIO Client `mc`), đóng gói trong [`ops/backup/`](../ops/backup/) và chạy qua profile `backup`.

---

## 1. Kiến trúc và Đảm bảo tính nhất quán

Trong LabelWeb, dữ liệu dự án nằm ở hai nơi liên kết chặt chẽ với nhau:
- **MongoDB (`image_annotation`):** `users`, `projects`, `images`, `evaluations` (Classification), `segmentations`, `finalmasks`, `aimodels`, `annotationjobs`, `activitylogs`.
- **MinIO:**
  - `originals`: ảnh gốc & thumbnail.
  - `final-masks`: ảnh mask 16-bit PNG đã duyệt/nháp và editable state JSON.
  - `aimodels`: trọng số model AI do admin upload và file label JSON.

Để tránh trạng thái bản ghi MongoDB tham chiếu tới object chưa có trên MinIO:
- **Khi Backup:** luôn chạy **`mongodump` trước**, sau đó **`mc mirror` các bucket MinIO sau**.
- **Khi Restore:** luôn **phục hồi các bucket MinIO trước**, sau đó mới chạy **`mongorestore --drop`** vào MongoDB.
- Sau khi restore xong, khởi động lại container `backend` để hàm `reconcileInterruptedApprovals` đối soát lại mọi giao dịch duyệt Final Mask (nếu có).

> **Lưu ý về trọng số MedSAM:** Trọng số nền `medsam_vit_b.pth` được lưu trong Docker volume riêng `medsam_models` (tự động tải và xác thực SHA-256 từ Zenodo khi khởi động lần đầu; nếu đã có file tại `ai-service/models/medsam_vit_b.pth` sẽ được dùng lại và sao chép sang volume). File không nằm trong MongoDB/MinIO nên khi khôi phục trên máy mới không có internet, hãy sao lưu kèm tệp trọng số cùng với `.env` và `backend/.env`.

---

## 2. Cấu hình lưu trữ, lịch chạy, mã hóa và retention

Trong file `.env` ở thư mục gốc dự án, cấu hình các biến sau:

```dotenv
# Thư mục lưu backup trên host (nên trỏ sang ổ đĩa riêng hoặc NAS đã mount)
LABELWEB_BACKUP_DIR=/mnt/lab-backup/labelweb

# Lịch chạy tự động (cron syntax, mặc định 02:00 sáng hằng ngày giờ Asia/Ho_Chi_Minh)
TZ=Asia/Ho_Chi_Minh
BACKUP_CRON=0 2 * * *

# Chính sách giữ bản lưu (Retention Policy)
BACKUP_RETENTION_DAYS=14
BACKUP_RETENTION_MIN_KEEP=7

# Mã hóa AES-256-CBC (PBKDF2 600.000 vòng, SHA-256)
BACKUP_ENCRYPTION_KEY=thay-bang-chuoi-bi-mat-manh-luu-ngoai-server
BACKUP_REQUIRE_ENCRYPTION=true
```

> **Quan trọng:** Tuyệt đối lưu `BACKUP_ENCRYPTION_KEY` ở nơi an toàn tách biệt với ổ đĩa chứa backup (password manager của lab). Nếu mất khóa này, các bản `.tar.gz.enc` sẽ không thể giải mã.

---

## 3. Vận hành Backup

### Bật backup tự động hằng ngày

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile backup up -d
```

### Chạy backup thủ công ngay lập tức

```bash
./ops/scripts/backup-now.sh
# Hoặc chạy trực tiếp bằng docker compose:
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile backup run --rm backup /scripts/backup.sh
```

Mỗi snapshot được lưu trong `${LABELWEB_BACKUP_DIR}/snapshots/<YYYYMMDDTHHMMSSZ>/`:
- `labelweb-backup-<id>.tar.gz.enc` (hoặc `.tar.gz` nếu không bật mã hóa)
- `SHA256SUMS` (checksum SHA-256 của archive)
- `metadata.json` (thống kê số document MongoDB và số object từng bucket MinIO)
- Log lưu tại `${LABELWEB_BACKUP_DIR}/logs/backup.log` (tự xoay vòng khi > 5 MiB) và chỉ số Prometheus ghi ra volume `backup_metrics`.

---

## 4. Quy trình Restore thủ công (An toàn & Có kiểm chứng)

Script restore **không bao giờ tự chạy theo lịch** và **bắt buộc xác nhận trước khi ghi đè**.

### Bước 1: Kiểm tra toàn vẹn và chạy thử (`--dry-run`)

```bash
./ops/scripts/restore.sh --backup /backups/snapshots/<BACKUP_ID> --dry-run
```

Lệnh này thực hiện:
1. Kiểm tra `SHA256SUMS` (dừng ngay nếu file bị hỏng hoặc bị sửa đổi).
2. Giải mã vào thư mục tạm cô lập (nếu có `.enc`), kiểm tra `gzip -t` và đọc `manifest.json`.
3. In ra thống kê MongoDB + MinIO dự kiến phục hồi và **không ghi bất kỳ dữ liệu nào**.

*(Nếu chỉ muốn kiểm tra checksum + giải mã nhanh mà không cần kết nối MongoDB/MinIO, dùng `--verify-only`.)*

### Bước 2: Tạm dừng `backend` và `ai-service` trước khi ghi đè dữ liệu thật

```bash
docker compose -f docker-compose.prod.yml stop frontend backend ai-service
```

### Bước 3: Chạy restore chính thức

```bash
./ops/scripts/restore.sh --backup /backups/snapshots/<BACKUP_ID>
```

Khi được hỏi, nhập chính xác cụm từ xác nhận `RESTORE LABELWEB` để thực hiện ghi đè MinIO và MongoDB.

### Bước 4: Khởi động lại stack và kiểm tra

```bash
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps
```

---

## 5. Kiểm thử Backup & Restore bằng dữ liệu giả

Repository đi kèm bộ test tích hợp cô lập [`ops/backup/tests/backupRestore.test.cjs`](../ops/backup/tests/backupRestore.test.cjs):
- Dựng cặp container MongoDB + MinIO nguồn và đích hoàn toàn tách biệt bằng `--tmpfs` và network tạm.
- Không đọc `.env`, `mongo_data/`, `minio_data/` hay dữ liệu thật của lab.
- Kiểm tra toàn bộ vòng đời: backup mã hóa → phát hiện archive hỏng checksum → dry-run không ghi dữ liệu → từ chối restore khi thiếu xác nhận → restore đầy đủ kèm khớp hash SHA-256 → retention policy.

```bash
node --test ops/backup/tests/backupRestore.test.cjs
```
