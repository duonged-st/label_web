# Hướng dẫn Giám sát & Cảnh báo (Monitoring & Alerting)

Stack giám sát của LabelWeb sử dụng các công cụ mã nguồn mở chuẩn gồm **Prometheus**, **Alertmanager**, **Grafana**, **Node Exporter**, **cAdvisor**, **Blackbox Exporter** và tùy chọn **NVIDIA DCGM Exporter**.

Toàn bộ stack được tách qua Docker Compose profile (`monitoring` và `monitoring-gpu`) để có thể bật/tắt độc lập mà không ảnh hưởng đến ứng dụng chính.

---

## 1. Các thành phần và Chỉ số theo dõi

| Thành phần | Profile | Vai trò & Chỉ số chính |
| --- | --- | --- |
| **Backend `/metrics`** | *(luôn có trong backend)* | `labelweb_http_requests_total`, `labelweb_http_request_duration_seconds`, `labelweb_medsam_queue_waiting`, `labelweb_medsam_queue_running`, `labelweb_medsam_duration_seconds`, `labelweb_dependency_up`, CPU/RAM/Event-loop của Node.js. |
| **Node Exporter** | `monitoring` | CPU host, RAM trống, dung lượng & I/O ổ đĩa, đồng thời đọc metric backup từ volume `backup_metrics` (`labelweb_backup_last_*`). |
| **cAdvisor** | `monitoring` | CPU, RAM và Network I/O từng container Docker. |
| **Blackbox Exporter** | `monitoring` | Kiểm tra HTTP health thực tế tới `frontend` (`/nginx-health`), `backend` (`/api/health`) và `minio` (`/minio/health/live`). |
| **MinIO Metrics** | `monitoring` | Scrape trực tiếp `/minio/v2/metrics/cluster`. |
| **NVIDIA DCGM Exporter** | `monitoring-gpu` | GPU utilization, VRAM (`DCGM_FI_DEV_FB_USED` / `FREE`) và nhiệt độ GPU (`DCGM_FI_DEV_GPU_TEMP`). |
| **Prometheus + Alertmanager + Grafana** | `monitoring` | Thu thập metrics (lưu mặc định 15 ngày / 2 GB), đánh giá Alert Rules và hiển thị Dashboard [`labelweb-overview.json`](../ops/monitoring/grafana/dashboards/labelweb-overview.json). |

---

## 2. Bảo mật truy cập (Không công khai ra Internet)

- Prometheus (`127.0.0.1:9090`), Alertmanager (`127.0.0.1:9093`) và Grafana (`127.0.0.1:3001`) **chỉ bind vào loopback `127.0.0.1`**.
- `node-exporter`, `cadvisor`, `blackbox-exporter` và `dcgm-exporter` không mở cổng ra host, chỉ giao tiếp trong mạng nội bộ Docker.
- Endpoint `/metrics` của `backend` được gắn trực tiếp ở root (`backend:5000/metrics`), không nằm dưới `/api/` nên Nginx cổng `80` không proxy ra ngoài.
- Grafana tắt đăng ký công khai (`GF_USERS_ALLOW_SIGN_UP=false`) và tắt truy cập ẩn danh (`GF_AUTH_ANONYMOUS_ENABLED=false`).

**Cách mở Grafana an toàn từ máy cá nhân qua SSH Tunnel:**

```bash
ssh -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 <user>@<lab-server-ip>
```

Sau đó mở trình duyệt tại `http://127.0.0.1:3001` (Grafana) hoặc `http://127.0.0.1:9090` (Prometheus).

---

## 3. Bật / Tắt độc lập bằng Docker Compose Profile

Trước khi bật lần đầu, đặt mật khẩu mạnh cho Grafana trong `.env`:

```dotenv
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=thay-bang-mat-khau-manh-it-nhat-12-ky-tu
```

### Bật Monitoring

```bash
# Trên máy không có GPU (hoặc không cần theo dõi GPU)
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile monitoring up -d

# Trên server lab có GPU NVIDIA + NVIDIA Container Toolkit
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile monitoring --profile monitoring-gpu up -d
```

### Tắt Monitoring (không làm gián đoạn ứng dụng LabelWeb)

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.ops.yml --profile monitoring --profile monitoring-gpu stop prometheus alertmanager grafana node-exporter cadvisor blackbox-exporter dcgm-exporter
```

*(Để bật với `docker-compose.yml` ở môi trường dev, gộp hai file: `docker compose -f docker-compose.yml -f docker-compose.ops.yml --profile monitoring up -d`.)*

---

## 4. Danh sách Cảnh báo cấu hình sẵn ([`alerts.yml`](../ops/monitoring/prometheus/alerts.yml))

| Alert | Điều kiện kích hoạt | Mức độ |
| --- | --- | --- |
| `LabelWebFrontendDown` | Probe `/nginx-health` lỗi > 1 phút | `critical` |
| `LabelWebBackendDown` | Scrape `/metrics` hoặc probe `/api/health` lỗi > 1 phút | `critical` |
| `LabelWebMongoDbDown` | `labelweb_dependency_up{dependency="mongodb"} == 0` > 1 phút | `critical` |
| `LabelWebMinioDown` | MinIO probe hoặc backend check lỗi > 1 phút | `critical` |
| `LabelWebAiServiceDown` | AI Service không phản hồi > 2 phút (gán nhãn thủ công vẫn chạy) | `warning` |
| `LabelWebDiskSpaceLow` / `Critical` | Ổ đĩa còn < 20% (5 phút) hoặc < 10% (2 phút) | `warning` / `critical` |
| `LabelWebMemoryHigh` | RAM host dùng > 90% trong 5 phút | `warning` |
| `LabelWebGpuMemoryHigh` / `TempHigh` | VRAM > 92% hoặc nhiệt độ GPU > 85°C trong 5 phút | `warning` |
| `LabelWebBackupFailed` | Lần backup gần nhất thất bại (`status == 0`) | `critical` |
| `LabelWebBackupStale` | Quá 36 giờ chưa có bản backup thành công | `warning` |
| `LabelWebHighApiErrorRate` | Tỷ lệ HTTP 5xx > 5% trong 5 phút (tối thiểu 10 requests) | `warning` |
| `LabelWebHighApiLatency` | Độ trễ p95 > 2 giây trong 5 phút (loại trừ `/sam` và `/upload`) | `warning` |
| `LabelWebMedSamQueueCongested` | Hàng đợi MedSAM >= 10 yêu cầu chờ trong 5 phút | `warning` |

### Cấu hình nhận thông báo (Slack / Webhook / Telegram / Email)

Chỉnh file [`ops/monitoring/alertmanager/alertmanager.yml`](../ops/monitoring/alertmanager/alertmanager.yml) (bỏ comment phần `webhook_configs` hoặc `slack_configs` rồi điền URL nội bộ/kênh của lab), sau đó tải lại cấu hình:

```bash
curl -X POST http://127.0.0.1:9093/-/reload
```
