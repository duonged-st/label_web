# Hướng dẫn Vận hành Hệ thống LabelWeb (Lab Operations)

Tài liệu này mô tả cách vận hành hằng ngày, kiểm tra sức khỏe dịch vụ, xử lý sự cố và rollback phiên bản cho LabelWeb ở quy mô phòng lab (5–7 người dùng đồng thời).

> **Lưu ý:** HTTPS/TLS chưa được cấu hình ở giai đoạn này và sẽ được bổ sung riêng ở reverse proxy phía trước khi mở rộng triển khai.

---

## 1. Kiến trúc triển khai và các Compose files

| File | Mục đích |
| --- | --- |
| [`docker-compose.yml`](../docker-compose.yml) | Môi trường phát triển local (build trực tiếp từ source code). |
| [`docker-compose.prod.yml`](../docker-compose.prod.yml) | Môi trường chạy lab/production dùng image từ Docker Hub, chạy độc lập. |
| [`docker-compose.ops.yml`](../docker-compose.ops.yml) | Dịch vụ vận hành tùy chọn (`backup`, `monitoring`, `monitoring-gpu`) bật/tắt theo Docker Compose profile. |

Mặc định khi chạy `docker compose -f docker-compose.prod.yml up -d`, chỉ 5 service cốt lõi được bật (`mongodb`, `minio`, `ai-service`, `backend`, `frontend`). Chỉ frontend mở cổng trên máy chủ. Nginx chuyển tiếp `/api/` đến `backend:5000` qua mạng Docker. Nếu lab dùng cổng 8855, đặt `LABELWEB_HTTP_PORT=8855` trong `.env` và cập nhật `CORS_ORIGINS` trong `backend/.env` theo địa chỉ web thực tế. Kiểm tra các công cụ ngoài Docker đang gọi trực tiếp cổng 5000, 27019, 9000 hoặc 9001 trước khi chuyển đổi.

**Khi nâng cấp** hãy thêm `-f docker-compose.ops.yml` vào các lệnh hoặc lịch chạy backup và monitoring đang dùng `--profile`. Giữ cùng bộ file và profile khi quản lý các dịch vụ này. Tránh `--remove-orphans` khi chỉ dùng file prod vì có thể xóa container vận hành.

---

## 2. Khởi động, kiểm tra trạng thái và thứ tự phụ thuộc

### Khởi động stack chính (CPU hoặc NVIDIA GPU)

```bash
# Chế độ CPU mặc định
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d

# Chế độ GPU NVIDIA (hoặc đặt LABELWEB_DEVICE=gpu trong .env)
LABELWEB_DEVICE=gpu docker compose -f docker-compose.prod.yml up -d
```

### Khởi động kèm Backup tự động và/hoặc Monitoring

```bash
# Bật thêm backup tự động hằng ngày
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile backup up -d

# Bật thêm stack giám sát (CPU host)
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile monitoring up -d

# Bật đầy đủ cả Backup + Monitoring + GPU Exporter trên máy có GPU NVIDIA
LABELWEB_DEVICE=gpu docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile backup --profile monitoring --profile monitoring-gpu up -d
```

### Thứ tự khởi động & Healthcheck

| Service | Healthcheck | Phụ thuộc khởi động |
| --- | --- | --- |
| `mongodb` | `mongosh` ping (`27017`) | Độc lập |
| `minio` | `mc ready local` | Độc lập |
| `ai-service` | `GET http://127.0.0.1:5001/health` (kèm `X-AI-Service-Token`) | Đợi `minio` healthy |
| `backend` | `GET http://127.0.0.1:5000/api/health` | Đợi `mongodb` & `minio` healthy (`ai-service` không chặn startup) |
| `frontend` | `GET http://127.0.0.1:80/nginx-health` | Đợi `backend` healthy |

Kiểm tra nhanh tình trạng toàn bộ container:

```bash
docker compose -f docker-compose.prod.yml ps
# Qua frontend, thay 80 bằng cổng web đã cấu hình nếu cần
curl -s http://127.0.0.1:80/api/health
```

Phản hồi mẫu của `/api/health`:
- `"status": "ok"` (HTTP `200`): MongoDB, MinIO và AI Service đều sẵn sàng.
- `"status": "degraded"` (HTTP `200`): MongoDB & MinIO ổn định, nhưng AI Service đang tắt/lỗi — **gán nhãn Classification và Segmentation thủ công vẫn hoạt động bình thường**.
- `"status": "unhealthy"` (HTTP `503`): MongoDB hoặc MinIO mất kết nối.

> **Tương thích ngược với `v1.1.0` và bản rollback cũ:** Healthcheck trong [`docker-compose.prod.yml`](../docker-compose.prod.yml) chấp nhận HTTP `200` (ảnh mới) hoặc `401`/`404` (ảnh `v1.1.0`/cũ chưa có route `/api/health`, khi `backend` đã lắng nghe thành công) và vẫn báo `unhealthy` khi gặp `503`/`5xx` hoặc không kết nối được; `frontend` kiểm tra `/nginx-health` và tự fallback sang `/` trên ảnh cũ.

---

## 3. Chính sách Restart và Giới hạn Log

- Toàn bộ container chạy lâu dài dùng `restart: unless-stopped`: tự khởi động lại khi gặp lỗi bất ngờ hoặc khi host reboot, nhưng không tự bật lại nếu quản trị viên chủ động `docker compose stop`.
- Docker logging driver cho tất cả container được giới hạn bằng `json-file` (`max-size: 10m`, `max-file: 5`) để tránh đầy ổ đĩa hệ thống.
- File log xác thực ứng dụng (`backend/logs/auth.log`) cũng tự xoay vòng khi vượt quá 5 MiB (giữ tối đa 3 bản lưu `.1`–`.3`).

---

## 4. Rollback phiên bản an toàn (tương thích CD)

Hệ thống hỗ trợ rollback toàn bộ stack hoặc từng service riêng lẻ theo các tag đã publish từ `.github/workflows/publish.yml` (`vX.Y.Z` hoặc `sha-<7-ký-tự>`).

### Dùng script hỗ trợ [`ops/scripts/rollback.sh`](../ops/scripts/rollback.sh)

```bash
# Kiểm tra trước (dry-run, không kéo image hay restart)
./ops/scripts/rollback.sh --tag v1.1.0 --dry-run

# Rollback toàn bộ frontend + backend + ai-service về v1.1.0
./ops/scripts/rollback.sh --tag v1.1.0

# Rollback riêng lẻ 1 service (ví dụ chỉ đưa frontend về commit cũ)
./ops/scripts/rollback.sh --frontend sha-8226efb
```

Script luôn thực hiện `pull` image đích trước khi thay container đang chạy; nếu tag không tồn tại trên Docker Hub, quá trình dừng lại trước khi ảnh hưởng dịch vụ hiện tại. Healthcheck của [`docker-compose.prod.yml`](../docker-compose.prod.yml) tương thích ngược với `v1.1.0` và các bản rollback cũ chưa có `/api/health` hoặc `/nginx-health`, tránh container bị đánh dấu `unhealthy` nhầm khi rollback.

### Rollback thủ công bằng Docker Compose

```bash
# Rollback toàn bộ stack
IMAGE_TAG=v1.1.0 docker compose -f docker-compose.prod.yml pull
IMAGE_TAG=v1.1.0 docker compose -f docker-compose.prod.yml up -d

# Rollback riêng frontend
FRONTEND_IMAGE_TAG=sha-8226efb docker compose -f docker-compose.prod.yml up -d --no-deps frontend
```

---

## 5. Xử lý sự cố thường gặp (Troubleshooting)

1. **`ai-service` down hoặc hết VRAM (`status: "degraded"`):**
   - Người dùng vẫn có thể gán nhãn Classification, vẽ/chỉnh sửa mask Segmentation, review và xuất kết quả thủ công bình thường; chỉ chức năng gợi ý AI (`Predict`) và MedSAM tạm thời trả về mã `503`/`504`.
   - Kiểm tra log AI Service: `docker compose -f docker-compose.prod.yml logs --tail=100 ai-service`.
   - Khởi động lại riêng AI Service: `docker compose -f docker-compose.prod.yml restart ai-service`.
   - Kiểm tra MinIO nếu AI Service không tải được model: `ai-service` sẽ tự động reconnect MinIO ở lần gọi tiếp theo khi MinIO hoạt động lại.

2. **`backend` báo `503` hoặc khởi động chậm:**
   - Kiểm tra trạng thái `mongodb` và `minio`: `docker compose -f docker-compose.prod.yml ps`.
   - `backend` tự thử kết nối lại MongoDB tối đa 10 lần khi khởi động (`MONGO_CONNECT_MAX_ATTEMPTS`) và tự đối soát trạng thái Final Mask sau khi MongoDB kết nối lại.
   - Xem log gần nhất: `docker compose -f docker-compose.prod.yml logs --tail=100 backend`.

3. **Người dùng bị giới hạn đăng nhập (`HTTP 429`):**
   - Mặc định mỗi IP được thử sai tối đa 15 lần trong 15 phút (`AUTH_LOGIN_MAX_ATTEMPTS`, `AUTH_LOGIN_WINDOW_MS`); đăng nhập thành công không bị tính vào giới hạn này (`skipSuccessfulRequests: true`).
   - Nếu nhiều người dùng chung NAT của phòng lab cùng gõ sai nhiều lần, có thể tăng nhẹ `AUTH_LOGIN_MAX_ATTEMPTS` trong `backend/.env` rồi khởi động lại `backend`.

4. **Upload ảnh hoặc model báo lỗi `413` hoặc `400`:**
   - Ảnh y tế hợp lệ cần có định dạng `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, `.tif`, `.tiff` và không vượt quá `MAX_IMAGE_UPLOAD_MB` (mặc định `100` MB mỗi tệp).
   - File model AI không vượt quá `MAX_MODEL_UPLOAD_MB` (mặc định `4096` MB).
