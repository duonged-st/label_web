# Segmentation 2D

Trong trang **Gán nhãn**, chọn tab **Gán nhãn theo vùng (Segmentation)**.
Sidebar, các trang quản lý và luồng Classification hiện có được giữ lại.

## Sử dụng

1. Chọn dataset, ảnh và nhãn. Danh sách ảnh tuân theo quyền dataset/phần ảnh của tài khoản.
2. Polygon: click thêm điểm, Enter / double-click / click điểm đầu để đóng; Esc hủy.
3. Brush được chọn sẵn khi mở ảnh: kéo để tô. Nét tiếp theo bổ sung vào vùng Brush đang chọn nếu cùng nhãn; chọn nhãn để bắt đầu vùng khác.
4. Eraser: chọn vùng Polygon/Brush rồi kéo để tẩy riêng vùng đó.
5. Ellipse / Box: kéo để tạo ROI. ROI được lưu trong JSON, không tự trở thành mask. Chọn vùng rồi nhấn **Tạo mask từ ROI** ở cột phải để tô kín hình bằng nhãn của vùng. Vùng đó trở thành mask Brush, có thể tô thêm/tẩy và xuất vào PNG. Undo đưa vùng trở lại ROI.
6. Chọn / sửa: kéo vùng để di chuyển; kéo đỉnh Polygon hoặc góc ROI để sửa hình. Nhãn vùng có thể đổi ở cột phải.
7. Cuộn để zoom quanh con trỏ; Pan hoặc Alt+kéo để di chuyển ảnh. Vừa khung đưa ảnh về khung nhìn ban đầu.
8. Undo/Redo bằng thanh công cụ hoặc Ctrl+Z / Ctrl+Y. Delete xóa vùng đang chọn.
9. Lưu, hoặc Lưu & ảnh tiếp. Chuyển ảnh/dataset/tab sẽ lưu các thay đổi đã hoàn tất lên máy chủ trước khi chuyển. Nếu lưu thất bại, thao tác chuyển bị chặn để giữ dữ liệu.

Sau khi nhấn **Lưu**, trang cuộn xuống phần **Xem trước sau khi lưu** gồm ba ô: **Ảnh gốc chưa mask**, **Ảnh có mask** (ảnh gốc chồng lớp mask màu bán trong suốt), và **Chỉ hiện mask** (màu nhãn trên nền đen). Cả ba dùng annotation máy chủ đã xác nhận lưu, được cập nhật khi lưu thành công và nạp lại khi mở ảnh đã gán. Nếu có chỉnh sửa chưa lưu hoặc lưu gặp lỗi, preview giữ bản đã lưu gần nhất và hiển thị thông báo. Ẩn/hiện mask trên canvas không thay đổi phần preview này. ROI chưa chuyển thành mask không xuất hiện trong preview mask.

Bản nháp của các thao tác đã hoàn tất được lưu trong localStorage theo người dùng/dataset/ảnh. Mở lại ảnh sẽ khôi phục bản nháp. Nếu phiên bản máy chủ đã đổi, giao diện yêu cầu chọn bản nháp hoặc bản máy chủ; không ghi đè tự động. Polygon chưa đóng cần được hoàn tất hoặc hủy trước khi lưu/chuyển.

## Lưu và phân quyền

- Collection MongoDB `segmentations`, khóa duy nhất `(imageId, userId)`. Annotation Segmentation và Evaluation Classification độc lập.
- `GET /api/segmentation/projects/:projectId`: bảng ID lớp ổn định và trạng thái Segmentation của người hiện tại trên các ảnh được cấp quyền.
- `GET /api/segmentation/images/:imageId`: nạp annotation của người hiện tại, nhãn và metadata.
- `PUT /api/segmentation/images/:imageId`: lưu `{width, height, revision, regions}`. Gửi đúng revision đang chỉnh; xung đột trả HTTP 409. Gửi `regions: []` để lưu annotation rỗng.
- Tất cả API nằm sau `verifyToken`, kiểm tra quyền dataset/phần ảnh, từ chối ảnh đang xóa. Client không thể chọn userId khác để đọc/ghi.
- Tọa độ luôn theo pixel ảnh gốc, gốc ở góc trên trái. Kích thước không được thay đổi sau bản lưu đầu tiên. Trình duyệt lấy naturalWidth/naturalHeight của ảnh thực.
- Đổi tên nhãn giữ nguyên classId. Xóa nhãn không tái sử dụng ID cũ. Annotation chứa lớp đã xóa vẫn đọc/xuất được, nhưng cần đổi nhãn hoặc xóa vùng trước khi lưu tiếp.
- Khi xóa ảnh, các annotation Segmentation liên quan cũng được dọn.

## Xuất dữ liệu

- **PNG màu** (trong menu **Tải bản cá nhân**): ảnh PNG RGB 8 bit, nền đen và mỗi lớp có màu tương ứng trong giao diện; tên tệp kết thúc bằng `_mask_mau.png`. Dùng ảnh này để mở bằng trình xem ảnh thông thường. Ảnh màu chỉ hiển thị vùng mask, không kèm ảnh gốc. Nếu chưa có pixel mask (chỉ có ROI hoặc đã tẩy hết), giao diện hướng dẫn tô mask/chuyển ROI.
- **Mask ID 16-bit:** tệp `_mask_ids_16bit.png`, ảnh xám một kênh đúng kích thước ảnh gốc. Pixel 0 là nền, 1..65535 là classId. PNG có thể trông gần đen trong trình xem ảnh vì ID lớp thường rất nhỏ. Bản này dành cho dữ liệu huấn luyện; vẫn cho xuất mask ID rỗng cho ảnh âm tính. Các tệp `_mask.png` xuất bởi phiên bản cũ cũng là bản ID lớp.
- Chỉ Polygon và Brush nằm trong PNG, bao gồm Brush được chuyển từ ROI. Mask chuyển từ ROI lưu hình chính xác trong `baseShape: {type: 'box' | 'ellipse', box: {x, y, width, height}}`; các nét Brush/Eraser được áp dụng tiếp theo theo thứ tự. Không xấp xỉ elip bằng polygon. Eraser chỉ tẩy vùng được chọn; vùng bên dưới hiện lại. Vùng tạo sau được ưu tiên khi chồng nhau. Các pixel được lấy mẫu ở tâm, không tạo ID trung gian do anti-alias.
- Ẩn/hiện và độ trong suốt chỉ phục vụ hiển thị, không loại vùng khỏi PNG.
- **JSON:** gồm imageId/tên ảnh, dataset, người gán, revision, thời gian, kích thước/tọa độ, bảng classId–nhãn–màu, hình học từng vùng, nét Brush/Eraser theo thứ tự và ROI. `unsavedDraft` cho biết kết quả xuất còn thay đổi chưa lưu hay không.
- Tạo PNG trong Web Worker để canvas vẫn phản hồi trong lúc xuất.

Đây là trình gán nhãn raster 2D thủ công cho các ảnh PNG/JPEG/WebP và định dạng trình duyệt đọc được; DICOM/volume cần chuyển ra ảnh 2D trước. Giới hạn một ảnh 64 triệu pixel, 1000 vùng và tổng 200.000 điểm. Công cụ SAM dùng MedSAM để đề xuất mask từ Box.

---

## Duyệt đồng thuận nhiều người gán (Multi-Rater Review)

Trang dành riêng cho **Admin** tại đường dẫn `/segmentation-review` (menu **Duyệt Segmentation**).

### Quyết định và hàng đợi

- Ảnh có bản gán đã lưu đi vào **Chờ duyệt**. Admin có thể **Duyệt** hoặc **Yêu cầu sửa**. Yêu cầu sửa cần ghi chú, người gán thấy ghi chú khi mở ảnh trong trình Segmentation.
- Quyết định gần nhất lưu người duyệt, thời điểm, ghi chú, phiên bản của các bản gán được chọn và mã nhận diện của toàn bộ tập phiên bản trên ảnh. Nếu ai lưu bản mới hoặc có thêm bản gán, ảnh quay về **Chờ duyệt**. API trả 409 khi admin gửi quyết định dựa trên tập phiên bản hoặc quyết định cũ.
- Lọc theo trạng thái, tên ảnh, số người gán hoặc **Có xung đột**. Bộ lọc xung đột tính trên tất cả bản gán có cùng kích thước đã lưu, theo ngưỡng gạch vàng và độ phân giải xem trước. Các ảnh không kiểm tra được được đếm riêng. **Duyệt & sang ảnh tiếp theo** mở ảnh chờ duyệt kế tiếp trong danh sách đã lọc.

Tab **Thống kê → Segmentation** đếm mỗi ảnh một lần theo trạng thái duyệt hiện tại và bỏ qua ảnh đang xóa. Tải mask và báo cáo JSON tại **Duyệt Segmentation**. CSV dành cho tab **Classification**.

### Chế độ xem (View Modes)
1. **Chế độ 3: Bản đồ đồng thuận (Consensus / Conflict View) - Mặc định**:
   * Mỗi pixel được tô màu theo nhãn chiếm đa số phiếu.
   * Độ đậm (Opacity) tỷ lệ thuận với mức độ đồng thuận $P_{\max}(x,y) = \frac{\max_c n_c(x,y)}{R}$.
   * Vùng có bất đồng thuận (tồn tại nhãn có $0 < P_c < \tau$, mặc định $\tau = 70\%$) được phủ họa tiết **gạch chéo vàng (Hatching Pattern)** sắc nét trong không gian màn hình.
   * Di chuột (probe) hiển thị tooltip chi tiết số người bầu cho từng nhãn tại toạ độ pixel đó. Click vào vùng xung đột tự động chuyển sang Chế độ 2 để soi chi tiết nhãn tương ứng.

2. **Chế độ 2: Lọc theo nhãn (Class-Isolated Multi-Rater View)**:
   * Chỉ hiển thị 1 nhãn được chọn, không tô đặc để tránh che khuất ảnh gốc.
   * Mỗi annotator được vẽ bằng một **đường viền màu riêng biệt** (bảng màu Okabe-Ito thân thiện với người mù màu + kiểu nét đứt).
   * Đường viền **Đa số (Majority Vote)** được vẽ bằng nét kép (viền đen nền + viền trắng nét đứt) rõ nét trên mọi nền ảnh.
   * Di chuột lên viền để làm nổi bật đường vẽ của người đó và xem chỉ số **Leave-One-Out** (so với đa số những người còn lại):
     * **Dice / IoU**: Hiển thị cạnh nhau trong bảng và tooltip. Dice = `2 × phần trùng / tổng diện tích hai mask`; IoU = `phần trùng / phần gộp`. Cùng một bản tham chiếu đa số trên 50% của những người còn lại, không tính phiếu của chính người đang đánh giá. Chưa đủ 2 người hoặc cả hai mask rỗng thì hiển thị `—`; chỉ một mask rỗng thì cả hai điểm bằng 0. Cảnh báo thấp giữ quy ước IoU < 70%, tương đương Dice < 82,35…%, không phải ngưỡng chuẩn y khoa. Thống kê ảnh lớn có thể tính ở độ phân giải thu nhỏ, cùng độ phân giải cho cả hai chỉ số.

3. **Xem trước PNG sẽ xuất**: Ba ô gồm ảnh gốc, ảnh chồng mask và mask màu trên nền đen. Cùng tập người gán đã chọn, kích thước gốc và quy tắc **trên 50%** như PNG 16-bit. Ngưỡng gạch vàng chỉ điều khiển cảnh báo. Ảnh có một bản gán hợp lệ mở thẳng chế độ này.

### Xuất dữ liệu đồng thuận
* **Mask đồng thuận (16-bit PNG)**: Tệp `<tên ảnh>_consensus_ids_16bit.png` ở độ phân giải gốc, xử lý từng dải hàng trong Web Worker. Pixel mang giá trị `classId` khi đạt đa số tuyệt đối ($n_c > R/2$), ngược lại là 0 (nền).
* **Báo cáo JSON**: Tệp `<tên ảnh>_consensus_report.json` bao gồm danh sách người gán, mã tập phiên bản, ngưỡng cảnh báo, cùng thống kê bản đồ và chỉ số `dice`, `iou` (giá trị 0–1 hoặc `null`) theo nhãn đã tính cho lựa chọn hiện tại trong `isolatedMetricsByClass`.

## MedSAM và triển khai

Khi nhiều người gửi Box, backend xếp yêu cầu hợp lệ theo thứ tự tiếp nhận. **Vị trí chờ 1** nghĩa là còn một yêu cầu đang xử lý trước bạn. Vị trí giảm tự động khi có người hoàn tất hoặc hủy. Đến lượt, MedSAM chạy ngay và trả về bản xem trước để bạn quyết định có áp dụng hay không.

Hàng đợi dùng chung cho các dự án trên một tiến trình backend, gồm một lượt chạy và tối đa 16 lượt chờ. Mỗi tài khoản được giữ một yêu cầu. Hủy hoặc chuyển ảnh sẽ bỏ lượt chờ ngay. Nếu mô hình đã bắt đầu tính toán, hệ thống bỏ kết quả khi hoàn tất rồi xử lý người kế tiếp. Thời hạn 180 giây cho suy luận tính từ khi đến lượt. Khởi động lại backend sẽ làm mất các yêu cầu đang chờ.

Trình duyệt dùng cùng API POST với `Accept: application/x-ndjson` để nhận trạng thái và kết quả trên một kết nối. Proxy cần chuyển tiếp từng phần phản hồi. Backend gửi `X-Accel-Buffering: no` cho Nginx. Client cũ vẫn nhận một phản hồi JSON khi hoàn tất.

Trong **Gán nhãn theo vùng**, chọn nhãn rồi chọn **SAM** trên thanh công cụ và kéo Box quanh đối tượng. Mask đề xuất hiện trên canvas. **Áp dụng mask SAM** thêm một vùng Brush vào bản nháp, có thể sửa bằng Brush/Eraser và Undo/Redo trước khi lưu. **Hủy SAM** hoặc Esc hủy đề xuất. Chuyển ảnh hoặc dataset hủy yêu cầu cũ và loại bỏ kết quả đến muộn.

MedSAM nằm trong container **ai-service**. Backend xác thực quyền ảnh trước khi chuyển object key MinIO và tọa độ Box sang API nội bộ /segment. Token nội bộ dùng chung cấu hình AI_SERVICE_TOKEN. Các API Classification tiếp tục sử dụng cơ chế model hiện tại.

Code kiến trúc được lấy từ repo MedSAM đã clone, commit d71e8a1a99ad751840a22a7fa3ecfb4166fb1488. Tiền xử lý và decoder theo MedSAM_Inference.py. Nguồn và giấy phép nằm trong ai-service/medsam_vendor/NOTICE và LICENSE.

Image AI chứa nguyên bản [trọng số MedSAM ViT-B phiên bản 1.0](https://doi.org/10.5281/zenodo.10689643) của Jun Ma và Bo Wang (2024), theo [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Thông tin ghi công và toàn văn giấy phép nằm trong `/app/medsam_vendor/NOTICE` và `/app/medsam_vendor/CC-BY-4.0.txt`.

Khi build chưa có cache, Docker tải tệp từ Zenodo và kiểm tra SHA-256 `34b34b78c1d18cb8c6bf84cf9c00e135d6d6c965699f3c0e31ef1bc9dcb5be74`. Build dừng nếu tải lỗi hoặc sai mã. File .pth vẫn được loại khỏi Git và ngữ cảnh build.

Khi chạy, tất cả nguồn đều phải khớp SHA-256 mong đợi. Thứ tự ưu tiên như sau.

1. Dùng tệp hợp lệ đã lưu trong volume tại `/models/medsam_vit_b.pth`.
2. Với SHA-256 mặc định, đọc trực tiếp bản trong image tại `/opt/medsam/medsam_vit_b.pth`. Bước này hoạt động ngoại tuyến, không ghi vào volume.
3. Nếu cần, dùng file cũ tại `/legacy-models/medsam_vit_b.pth` và sao chép sang volume khi có quyền ghi.
4. Nếu chưa có bản hợp lệ và `MEDSAM_AUTO_DOWNLOAD=true` (mặc định), tải về volume theo `MEDSAM_DOWNLOAD_URL`, `MEDSAM_DOWNLOAD_TIMEOUT_SECONDS` và `MEDSAM_DOWNLOAD_RETRIES`. Đặt `MEDSAM_AUTO_DOWNLOAD=false` để cấm tải khi chạy. Với trọng số khác, đặt `MEDSAM_EXPECTED_SHA256` tương ứng trong `.env`.

Nếu không có trọng số hợp lệ, chỉ MedSAM chuyển sang `disabled`. Classification vẫn dùng các model riêng.

Khi ai-service khởi động, MedSAM ưu tiên CUDA nếu container truy cập được GPU và tự dùng CPU khi CUDA không khả dụng. Model được nạp với khóa `builtin:medsam` và `pinned=true`. Mỗi thời điểm xử lý một yêu cầu SAM. Box đóng vai trò prompt, mask đề xuất có thể mở rộng qua Box theo kết quả model. Ảnh tối đa 32 Mi pixel, cùng giới hạn 60.000 dải pixel mask cho mỗi annotation.

Cấu hình mặc định của MedSAM sử dụng **Mixed Precision + CPU RAM Cache**:

- `MEDSAM_PRECISION=mixed` *(mặc định)*: trên GPU, **Image Encoder** chạy FP16 để giảm VRAM và tăng tốc, còn **Prompt Encoder** và **Mask Decoder** giữ nguyên FP32 để bảo toàn độ ổn định số học. Trên CPU, dịch vụ tự động sử dụng FP32 (`medsam.requested_precision` vẫn hiển thị giá trị được yêu cầu, `medsam.precision` hiển thị `"fp32"`).
- `MEDSAM_EMBEDDING_CACHE_DEVICE=cpu` *(mặc định)*: lưu LRU cache tối đa 32 ảnh embedding trên CPU RAM thay vì VRAM GPU (khoảng **64 MiB** ở `mixed`/`fp16`, hoặc **128 MiB** ở `fp32`), dùng chung giữa các người gán trong cùng tiến trình. Khi đầy, cache loại ảnh lâu nhất chưa được dùng lại (LRU). Dịch vụ vẫn đọc ảnh và kiểm tra kích thước cùng mã SHA-256 của các pixel RGB trước khi dùng lại đặc trưng. Mỗi Box mới được giải mã riêng. Khởi động lại dịch vụ sẽ xóa cache.
- Pipeline tách **CPU preprocessing** và **GPU inference** (duy nhất 1 tác vụ GPU tại một thời điểm) với hàng đợi ưu tiên 3 mức (`cached segment` > `cold segment` > `precompute` nền, FIFO trong cùng mức):
  - `MEDSAM_GRAYSCALE_FASTPATH=true` *(ai-service, mặc định)*: tăng tốc resize SciPy trên ảnh grayscale lớn tuyệt đối (`R == G == B`) mà vẫn giữ kết quả khớp từng bit.
  - `MEDSAM_PREPROCESS_CONCURRENCY=2` *(backend & ai-service, mặc định `2`, phạm vi `1..4`)*: giới hạn số ảnh mới tải/resize song song trên CPU để tránh quá tải RAM; trên máy RAM ≤ 8 GB có thể đặt về `1`.
  - `MEDSAM_QUEUE_STARVATION_LIMIT=4` *(backend)* và `MEDSAM_GPU_STARVATION_LIMIT=4` *(ai-service)*: ngưỡng bỏ qua tối đa trước khi nâng ưu tiên tác vụ chờ lâu hơn để chống starvation.
  - Khi người dùng khoanh Box đúng ảnh đang chạy `precompute`, backend cho phép yêu cầu `/segment` tham gia ngay (`joining lane`) để AI Service nâng ưu tiên GPU ticket từ `precompute (2)` → `cold segment (1)`, chỉ encode 1 lần và không chặn làn ảnh đã cache.
- Có thể chuyển lại cấu hình khác bất kỳ lúc nào qua biến môi trường: `MEDSAM_PRECISION=fp32` (FP32 toàn bộ), `MEDSAM_PRECISION=fp16` (Full FP16), hoặc `MEDSAM_EMBEDDING_CACHE_DEVICE=gpu` (giữ cache trên VRAM khi chạy GPU).
- **Thứ tự ưu tiên biến môi trường (cao → thấp):**
  1. Biến môi trường của shell khi chạy `docker compose` (ví dụ `MEDSAM_PRECISION=fp32 docker compose -f docker-compose.prod.yml up -d`).
  2. File `.env` ở thư mục gốc repo (được Compose thay thế vào `services.ai-service.environment` và `services.backend.environment`).
  3. File `backend/.env` (`env_file`). Vì mục `environment` trong `docker-compose.yml` và `docker-compose.prod.yml` ghi đè `env_file`, hãy đặt các biến `MEDSAM_*` trong **`.env` gốc hoặc biến môi trường shell**, không đặt trong `backend/.env`.
  4. Giá trị mặc định khi không khai báo hoặc để rỗng — do đó file `.env` cũ trên server lab chưa có các biến này vẫn tương thích bình thường và tự động nhận cấu hình mặc định mới.
- Endpoint nội bộ `/health` (và `dependencies.aiService` của `/api/health`) cùng log khởi động báo rõ trạng thái và cấu hình thực tế qua `medsam.device`, `medsam.precision`, `medsam.requested_precision`, và `medsam.cache_device`.

Build bằng docker compose build ai-service backend frontend, sau đó docker compose up -d --no-build. Bản triển khai này thay SLIC bằng MedSAM và sử dụng 5 container.

Compose mặc định chạy AI service bằng CPU. Nếu Docker đã được cấu hình để cấp GPU NVIDIA hỗ trợ CUDA 12.6, đặt `$env:LABELWEB_DEVICE = "gpu"` trong PowerShell rồi chạy `docker compose up -d --no-build`. Với Bash, dùng `LABELWEB_DEVICE=gpu docker compose up -d --no-build`. Đặt `LABELWEB_DEVICE=cpu` để khởi động lại ở chế độ CPU.
