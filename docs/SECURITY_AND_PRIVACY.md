# Bảo mật & Hướng dẫn Ẩn danh Dữ liệu Ảnh Y tế (Security & Privacy)

Tài liệu này tổng hợp các lớp bảo vệ đã được triển khai cho LabelWeb và quy trình bắt buộc ẩn danh (de-identification) dữ liệu ảnh y tế trước khi upload lên hệ thống.

---

## 1. Các biện pháp bảo mật đã áp dụng trong hệ thống

### 1.1 Bảo vệ xác thực & Giới hạn tốc độ (Rate Limiting)
- `POST /api/login`: sử dụng `express-rate-limit` giới hạn mặc định **15 lần đăng nhập sai / 15 phút / IP** (`skipSuccessfulRequests: true` nên người dùng đăng nhập đúng trong cùng mạng lab không bị khóa nhầm).
- `POST /api/register`: giới hạn mặc định **10 lần / giờ / IP** và chặn người dùng tự truyền `role`, `allowedProjects`, `projectPermissions`.
- `JWT`: ký và xác thực cố định thuật toán `HS256` (`algorithms: ['HS256']`), khóa bí mật `JWT_SECRET` tối thiểu 32 ký tự không cho phép giá trị mặc định yếu.
- `app.set('trust proxy', 1)` để lấy đúng IP client thực tế qua `X-Forwarded-For` từ Nginx.

### 1.2 Security Headers & CORS
- **Backend (`helmet`):** thiết lập `X-Content-Type-Options: nosniff`, `X-Frame-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Resource-Policy: same-site`, tắt `X-Powered-By`, và không bật `HSTS` / `upgrade-insecure-requests` để tương thích triển khai HTTP nội bộ trước khi cấu hình HTTPS riêng.
- **Nginx (`frontend/nginx.conf`):** tắt `server_tokens off`, bổ sung `X-Content-Type-Options`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`.
- **CORS:** bắt buộc khớp danh sách origin trong `CORS_ORIGINS` (hoặc danh sách `localhost`/`127.0.0.1` khi chưa cấu hình), tự động loại bỏ ký tự `*` để không bao giờ kết hợp wildcard với `credentials: true`.

### 1.3 Phân quyền & Kiểm soát Upload
- Mọi route nghiệp vụ yêu cầu JWT hợp lệ và tra cứu lại `role` + `projectPermissions` hiện hành từ MongoDB ở mỗi request (thu hồi quyền có hiệu lực ngay lập tức).
- Bucket MinIO (`originals`, `final-masks`) được khóa chế độ private; ảnh chỉ được phục vụ qua route backend có kiểm tra quyền dự án/phần ảnh.
- Upload ảnh (`POST /api/upload`): làm sạch tên file chống path traversal (`sanitizeUploadFilename`), chỉ cho phép định dạng ảnh hợp lệ (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, `.tif`, `.tiff`), từ chối SVG/HTML/JS/executable và giới hạn kích thước mỗi tệp (`MAX_IMAGE_UPLOAD_MB`, mặc định `100` MB).
- Upload AI Model (`POST /api/ai-models/upload`): chỉ Admin được phép, làm sạch tên file và giới hạn dung lượng (`MAX_MODEL_UPLOAD_MB`, mặc định `4096` MB).
- Export CSV: kiểm tra hợp lệ `ObjectId` cho `projectId` / `userId` và làm sạch tên file trả về.

### 1.4 An toàn Log (Log Hygiene)
- Không ghi mật khẩu, JWT token, `MONGO_URI`, `AI_SERVICE_TOKEN`, `MINIO_SECRET_KEY` hay nội dung nhị phân/base64 ảnh y tế vào log ứng dụng (stdout) hoặc `ActivityLog`.
- Tên người dùng và IP trong log `[AUTH][...]` được làm sạch ký tự xuống dòng/điều khiển qua `backend/utils/safeLog.js` để ngăn log injection; Docker xoay vòng log stdout (`10m` × `5`).

---

## 2. Hướng dẫn Ẩn danh Dữ liệu Ảnh Y tế Trước khi Upload (De-identification)

LabelWeb lưu trữ ảnh web (PNG/JPEG/WebP/TIFF/BMP) phục vụ gán nhãn Classification & Segmentation. **Mọi dữ liệu y tế phải được ẩn danh hoàn toàn trước khi đưa lên hệ thống**, tuyệt đối không upload trực tiếp ảnh thô còn chứa thông tin định danh bệnh nhân (PHI/PII).

### Checklist bắt buộc trước khi upload lên LabelWeb

1. **Loại bỏ thông tin bệnh nhân từ nguồn DICOM (nếu xuất phát từ CT / MRI / X-ray / Siêu âm):**
   - Dùng công cụ chuẩn như **CTP (Clinical Trial Processor)**, **DICOM Anonymizer**, hoặc Python **`pydicom`** để xóa các thẻ DICOM chứa thông tin định danh trước khi chuyển sang PNG/JPEG:
     - `PatientName`, `PatientID`, `PatientBirthDate`, `PatientSex` (nếu không cần cho nghiên cứu), `PatientAddress`, `PatientTelephoneNumbers`
     - `InstitutionName`, `ReferringPhysicianName`, `PerformingPhysicianName`, `OperatorsName`
     - `StudyDate`, `SeriesDate`, `AcquisitionDate`, `AccessionNumber`, `StudyID`
     - Các thẻ Private Tags của máy chụp (`remove_private_tags()`).
2. **Xóa chữ / thông tin bệnh nhân dính trực tiếp trên điểm ảnh (Burned-in PHI):**
   - Nhiều ảnh X-quang, siêu âm, nội soi có **tên bệnh nhân, mã bệnh án, ngày sinh, tên bệnh viện** in thẳng lên góc ảnh.
   - Phải cắt viền (crop) hoặc bôi đen vùng chứa chữ nhận diện (mask out / redact pixels) trước khi upload lên LabelWeb.
3. **Đặt lại tên tệp và tên thư mục bằng mã ẩn danh (Pseudo-ID):**
   - **Không dùng** tên file kiểu `Nguyen_Van_A_1985_BN12345.png`.
   - Đổi tên theo mã nghiên cứu nội bộ, ví dụ: `study01_case0042_slice018.png`.
4. **Xóa toàn bộ siêu dữ liệu (EXIF / XMP / IPTC / PNG text chunks):**
   - Ảnh chụp từ máy ảnh y tế hoặc phần mềm chuyển đổi có thể mang theo EXIF GPS, ngày chụp, tên thiết bị hoặc ghi chú trong chunk text.
   - Khuyến nghị chạy làm sạch metadata hàng loạt trước khi upload (ví dụ bằng `exiftool -all= *.png` hoặc Pillow/ImageMagick khi convert sang PNG sạch).
5. **Kiểm tra mẫu ngẫu nhiên trước khi chia phần cho Annotator:**
   - Sau khi chuẩn bị bộ ảnh sạch, admin kiểm tra ngẫu nhiên 5–10 ảnh trên màn hình **Image Management** để chắc chắn không còn thông tin cá nhân trên ảnh hay tên tệp trước khi giao việc (`Annotation Jobs`).
6. **Không chia sẻ tài khoản và không xuất dữ liệu ra máy cá nhân không được phép:**
   - Tạo tài khoản riêng cho từng annotator/reviewer để Activity Log ghi nhận đúng người thao tác.
   - Khi nghỉ việc hoặc kết thúc dự án, admin thu hồi quyền dự án hoặc xóa tài khoản ngay trên giao diện **User Management**.
