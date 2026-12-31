# Hướng dẫn Vận hành Hệ thống LabelWeb (Lab Operations)

Tài liệu này mô tả cách vận hành hằng ngày, kiểm tra dịch vụ, xử lý sự cố và rollback phiên bản cho LabelWeb ở quy mô phòng lab (5–7 người dùng đồng thời).

> **Lưu ý:** HTTPS/TLS chưa được cấu hình ở giai đoạn này và sẽ được bổ sung riêng ở reverse proxy phía trước khi mở rộng triển khai.

---

## 1. Kiến trúc triển khai và các Compose files

| File | Mục đích |
| --- | --- |
| [`docker-compose.yml`](../docker-compose.yml) | Môi trường phát triển local (build trực tiếp từ source code, mở cổng debug trên `127.0.0.1`). |
| [`docker-compose.prod.yml`](../docker-compose.prod.yml) | Môi trường chạy lab/production dùng image từ Docker Hub, chỉ mở cổng web frontend. |
| [`docker-compose.ops.yml`](../docker-compose.ops.yml) | Dịch vụ backup tự động tùy chọn (`--profile backup`). |

Mặc định khi chạy `docker compose -f docker-compose.prod.yml up -d`, 5 service cốt lõi được bật (`mongodb`, `minio`, `ai-service`, `backend`, `frontend`). Chỉ frontend mở cổng trên máy chủ (mặc định `80`, đặt qua `LABELWEB_HTTP_PORT` trong `.env`). Nginx chuyển tiếp `/api/` đến `backend:5000` qua mạng Docker. Nếu đổi cổng web (ví dụ `8855`), cập nhật `CORS_ORIGINS` trong `backend/.env` theo địa chỉ web thực tế.

---

## 2. Khởi động và kiểm tra trạng thái

### Khởi động stack chính (CPU hoặc NVIDIA GPU)

```bash
# Chế độ CPU mặc định
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d

# Chế độ GPU NVIDIA (hoặc đặt LABELWEB_DEVICE=gpu trong .env)
LABELWEB_DEVICE=gpu docker compose -f docker-compose.prod.yml up -d
```

### Khởi động kèm Backup tự động

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile backup up -d
```

Tránh `--remove-orphans` khi chỉ chạy file prod nếu đang bật container backup từ `docker-compose.ops.yml`.

### Kiểm tra nhanh trạng thái

Docker healthcheck đã được lược bỏ để Compose gọn hơn và tương thích mọi phiên bản image khi rollback. Khi khởi động, `backend` tự thử kết nối lại MongoDB tối đa 10 lần và kết nối MinIO theo từng request; toàn bộ container dùng `restart: unless-stopped`.

```bash
docker compose -f docker-compose.prod.yml ps
# Thay 80 bằng cổng web đã cấu hình nếu cần
curl -s http://127.0.0.1:80/api/health
```

Phản hồi mẫu của `/api/health`:
- `"status": "ok"` (HTTP `200`): MongoDB, MinIO và AI Service đều sẵn sàng.
- `"status": "degraded"` (HTTP `200`): MongoDB & MinIO ổn định, nhưng AI Service đang tắt/lỗi — **gán nhãn Classification và Segmentation thủ công vẫn hoạt động bình thường**.
- `"status": "unhealthy"` (HTTP `503`): MongoDB hoặc MinIO mất kết nối.

---

## 3. Chính sách Restart và Giới hạn Log

- Toàn bộ container dùng `restart: unless-stopped`: tự khởi động lại khi gặp lỗi hoặc khi host reboot, nhưng không tự bật lại nếu quản trị viên chủ động `docker compose stop`.
- Docker logging driver cho tất cả container được giới hạn bằng `json-file` (`max-size: 10m`, `max-file: 5`) để tránh đầy ổ đĩa hệ thống.
- Sự kiện xác thực ứng dụng (`[AUTH][...]`) được ghi ra stdout container (xoay vòng bởi Docker `json-file`) cùng `ActivityLog` trong MongoDB, đã làm sạch chống log injection qua `backend/utils/safeLog.js`.

---

## 4. Rollback phiên bản an toàn (tương thích CD)

Hệ thống hỗ trợ rollback toàn bộ stack hoặc từng service riêng lẻ theo các tag đã publish từ `.github/workflows/publish.yml` (`vX.Y.Z` hoặc `sha-<7-ký-tự>`).

### Dùng script [`ops/scripts/rollback.sh`](../ops/scripts/rollback.sh)

```bash
# Kiểm tra trước (dry-run, không kéo image hay restart)
./ops/scripts/rollback.sh --tag v1.2.2 --dry-run

# Rollback toàn bộ frontend + backend + ai-service về v1.2.2
./ops/scripts/rollback.sh --tag v1.2.2

# Rollback riêng lẻ 1 service (ví dụ chỉ đưa frontend về commit cũ)
./ops/scripts/rollback.sh --frontend sha-8226efb
```

Script tải image đích trước khi thay container đang chạy; nếu tag không tồn tại trên Docker Hub, quá trình dừng ở bước tải. Kiểm tra biến tag riêng của từng dịch vụ (`FRONTEND_IMAGE_TAG`, `BACKEND_IMAGE_TAG`, `AI_SERVICE_IMAGE_TAG`) vì chúng ưu tiên cao hơn `IMAGE_TAG`.

### Rollback thủ công bằng Docker Compose

```bash
IMAGE_TAG=v1.2.2 docker compose -f docker-compose.prod.yml pull frontend backend ai-service
IMAGE_TAG=v1.2.2 docker compose -f docker-compose.prod.yml up -d --no-deps frontend backend ai-service

# Rollback riêng frontend
FRONTEND_IMAGE_TAG=sha-8226efb docker compose -f docker-compose.prod.yml up -d --no-deps frontend
```

---

## 5. Xử lý sự cố thường gặp (Troubleshooting)

1. **`ai-service` down hoặc hết VRAM (`status: "degraded"`):**
   - Classification, vẽ/chỉnh sửa mask Segmentation, review và xuất kết quả thủ công vẫn hoạt động bình thường; chỉ gợi ý AI (`Predict`) và MedSAM tạm thời trả về `503`/`504`.
   - Xem log: `docker compose -f docker-compose.prod.yml logs --tail=100 ai-service`.
   - Khởi động lại riêng AI Service: `docker compose -f docker-compose.prod.yml restart ai-service`.

2. **`backend` báo `503` hoặc khởi động chậm:**
   - Kiểm tra `mongodb` và `minio`: `docker compose -f docker-compose.prod.yml ps`.
   - `backend` tự thử kết nối lại MongoDB tối đa 10 lần khi khởi động (`MONGO_CONNECT_MAX_ATTEMPTS`) và tự đối soát trạng thái Final Mask sau khi kết nối lại.
   - Xem log: `docker compose -f docker-compose.prod.yml logs --tail=100 backend`.

3. **Người dùng bị giới hạn đăng nhập (`HTTP 429`):**
   - Mặc định mỗi IP được thử sai tối đa 15 lần trong 15 phút (`AUTH_LOGIN_MAX_ATTEMPTS`, `AUTH_LOGIN_WINDOW_MS`); đăng nhập thành công không bị tính.
   - Nếu nhiều người chung NAT phòng lab cùng gõ sai, tăng nhẹ `AUTH_LOGIN_MAX_ATTEMPTS` trong `backend/.env` rồi khởi động lại `backend`.

4. **Upload ảnh hoặc model báo lỗi `413` hoặc `400`:**
   - Ảnh hợp lệ: `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, `.tif`, `.tiff`, tối đa `MAX_IMAGE_UPLOAD_MB` (mặc định `100` MB mỗi tệp).
   - File model AI tối đa `MAX_MODEL_UPLOAD_MB` (mặc định `4096` MB).
